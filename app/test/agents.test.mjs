import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeAdapter } from '../server/agents/claude.mjs';
import { createAgentPool, handleAgentMessages } from '../server/agents/pool.mjs';
import { createAdapterRegistry, defaultRegistry } from '../server/agents/registry.mjs';
import { agentEnv, createAgentSession } from '../server/agents/session.mjs';
import { createHub } from '../server/hub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fixtures', 'fake-claude.mjs');
const TOOLS = ['check', 'trace', 'ask_user'];

// On macOS the temp folder is under /var, a link to /private/var. A child reports the real path.
function tmp(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slop-app-agent-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The real adapter, run on the fake CLI through node. So the test needs no executable bit.
function fakeClaude() {
  const adapter = createClaudeAdapter();
  return {
    ...adapter,
    command(turn) {
      const c = adapter.command(turn);
      return { ...c, command: process.execPath, args: [FAKE, ...c.args] };
    },
  };
}

function turn(over = {}) {
  return {
    text: 'hello',
    sessionId: '11111111-2222-4333-8444-555555555555',
    resume: false,
    mcpServer: 'slop',
    mcpConfigPath: '/x/mcp.json',
    systemPromptPath: '/x/prompt.md',
    allowedTools: TOOLS,
    ...over,
  };
}

const argAfter = (args, flag) => args[args.indexOf(flag) + 1];
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('claude adapter builds an arg array that locks the agent to the slop tools', () => {
  const cmd = createClaudeAdapter().command(turn());
  assert.equal(cmd.command, 'claude');
  assert.equal(cmd.stdin, 'hello');
  const a = cmd.args;
  for (const flag of ['-p', '--verbose', '--strict-mcp-config']) assert.ok(a.includes(flag), flag);
  assert.equal(argAfter(a, '--output-format'), 'stream-json');
  assert.equal(argAfter(a, '--mcp-config'), '/x/mcp.json');
  assert.equal(argAfter(a, '--append-system-prompt-file'), '/x/prompt.md');
  assert.equal(argAfter(a, '--tools'), '');
  assert.equal(argAfter(a, '--permission-mode'), 'dontAsk');
  assert.equal(argAfter(a, '--allowedTools'), 'mcp__slop__check,mcp__slop__trace,mcp__slop__ask_user');
  assert.equal(argAfter(a, '--session-id'), '11111111-2222-4333-8444-555555555555');
  assert.ok(!a.includes('--resume'));
  assert.ok(!a.includes('hello'), 'the prompt goes on stdin, never in argv');

  const later = createClaudeAdapter({ bin: '/opt/claude', model: 'sonnet' }).command(turn({ resume: true })).args;
  assert.equal(argAfter(later, '--resume'), '11111111-2222-4333-8444-555555555555');
  assert.equal(argAfter(later, '--model'), 'sonnet');
  assert.ok(!later.includes('--session-id'));
});

test('claude adapter normalizes stream-json events', () => {
  const ad = createClaudeAdapter();
  assert.deepEqual(ad.parseLine('{"type":"system","subtype":"init","session_id":"s1","mcp_servers":[{"name":"slop","status":"failed"}]}'), [
    { type: 'session', id: 's1', mcpServers: [{ name: 'slop', status: 'failed' }] },
  ]);
  assert.deepEqual(
    ad.parseLine(JSON.stringify({ type: 'assistant', message: { content: [
      { type: 'text', text: 'hi' },
      { type: 'tool_use', id: 't1', name: 'mcp__slop__check', input: { spec: 'a.qnt' } },
      { type: 'thinking', thinking: 'secret' },
    ] } })),
    [
      { type: 'text', text: 'hi' },
      { type: 'tool_call', id: 't1', server: 'slop', tool: 'check', input: { spec: 'a.qnt' } },
    ],
  );
  assert.deepEqual(
    ad.parseLine(JSON.stringify({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
      { type: 'tool_result', tool_use_id: 't2', content: 'plain' },
    ] } })),
    [
      { type: 'tool_result', id: 't1', ok: false, text: 'a\nb' },
      { type: 'tool_result', id: 't2', ok: true, text: 'plain' },
    ],
  );
  assert.deepEqual(ad.parseLine('{"type":"result","subtype":"success","is_error":false,"result":"ok"}'), [{ type: 'done', ok: true, text: 'ok' }]);
  assert.deepEqual(ad.parseLine('{"type":"result","subtype":"error_max_turns","is_error":true}'), [{ type: 'done', ok: false, text: 'error_max_turns' }]);
  assert.deepEqual(ad.parseLine('{"type":"rate_limit_event"}'), []);
  assert.deepEqual(ad.parseLine('garbage'), []);
  assert.deepEqual(ad.parseLine(''), []);
});

test('the registry has one adapter and rejects an unknown name or a bad adapter', () => {
  assert.deepEqual(defaultRegistry().names(), ['claude']);
  assert.throws(() => defaultRegistry().create('nope'), /unknown agent "nope".*claude/);
  const reg = createAdapterRegistry();
  reg.register('bad', () => ({ name: 'bad' }));
  assert.throws(() => reg.create('bad'), /must define command\(\) and parseLine\(\)/);
  assert.throws(() => reg.register('Bad Name', () => ({})), /adapter name/);
});

function sessionWith(t, adapter, extra = {}) {
  const events = [];
  const cwd = tmp(t);
  const session = createAgentSession({
    adapter,
    cwd,
    mcpServer: 'slop',
    mcpConfigPath: join(cwd, 'mcp.json'),
    systemPromptPath: join(cwd, 'prompt.md'),
    allowedTools: TOOLS,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { session, cwd, events };
}

test('session runs the adapter on a fake CLI, streams events and resumes on the next turn', async (t) => {
  const argsOut = join(tmp(t), 'args.json');
  const { session, events, cwd } = sessionWith(t, fakeClaude(), { env: { FAKE_ARGS_OUT: argsOut } });

  assert.equal((await session.send('-p is not a flag here')).ok, true);
  assert.deepEqual(events.map((e) => e.type), ['turn_start', 'session', 'text', 'tool_call', 'tool_result', 'done', 'turn_end']);
  assert.equal(events[2].text, 'echo: -p is not a flag here');
  assert.equal(events[3].tool, 'check');
  const seen = readJson(argsOut);
  assert.equal(seen.stdin, '-p is not a flag here');
  assert.equal(seen.cwd, cwd);
  assert.ok(seen.args.includes('--session-id'));

  await session.send('again');
  assert.equal(argAfter(readJson(argsOut).args, '--resume'), argAfter(seen.args, '--session-id'), 'the second turn resumes');
});

test('session reports a failed turn, a crash and a missing program as events', async (t) => {
  {
    const { session, events } = sessionWith(t, fakeClaude(), { env: { FAKE_MODE: 'fail' } });
    assert.equal((await session.send('x')).ok, false);
    assert.deepEqual(events.at(-1), { type: 'turn_end', ok: false });
  }
  {
    const { session, events } = sessionWith(t, fakeClaude(), { env: { FAKE_MODE: 'crash' } });
    assert.equal((await session.send('x')).ok, false);
    const err = events.find((e) => e.type === 'error');
    assert.match(err.message, /exited with code 3/);
    assert.match(err.message, /fake: boom/);
  }
  {
    const { session, events } = sessionWith(t, createClaudeAdapter({ bin: join(tmpdir(), 'no-such-agent-cli') }));
    assert.equal((await session.send('x')).ok, false);
    assert.match(events.find((e) => e.type === 'error').message, /could not start .*ENOENT/);
  }
});

test('session runs one turn at a time, stop() kills the child, and a long turn times out', async (t) => {
  const { session, events } = sessionWith(t, fakeClaude(), { env: { FAKE_MODE: 'hang' } });
  const running = session.send('one');
  assert.equal(session.busy, true);
  await assert.rejects(session.send('two'), /busy/);
  session.stop();
  assert.equal((await running).ok, false);
  assert.equal(session.busy, false);
  assert.ok(events.some((e) => e.type === 'turn_end' && e.ok === false));

  const slow = sessionWith(t, fakeClaude(), { env: { FAKE_MODE: 'hang' }, turnTimeoutMs: 200 });
  assert.equal((await slow.session.send('one')).ok, false);
  assert.match(slow.events.find((e) => e.type === 'error').message, /timed out after 200 ms/);
});

test('a failed first turn starts a new conversation, and only a good turn turns resume on', async (t) => {
  const dir = tmp(t);
  const argsOut = join(dir, 'args.json');
  const modeFile = join(dir, 'mode');
  const { session } = sessionWith(t, fakeClaude(), { env: { FAKE_ARGS_OUT: argsOut, FAKE_MODE_FILE: modeFile } });

  writeFileSync(modeFile, 'crash');
  assert.equal((await session.send('one')).ok, false);
  const a1 = readJson(argsOut).args;
  writeFileSync(modeFile, 'ok');
  assert.equal((await session.send('two')).ok, true);
  const a2 = readJson(argsOut).args;
  assert.ok(a2.includes('--session-id'), 'no resume after a failed first turn');
  assert.notEqual(argAfter(a2, '--session-id'), argAfter(a1, '--session-id'), 'a new conversation id');
  await session.send('three');
  assert.equal(argAfter(readJson(argsOut).args, '--resume'), argAfter(a2, '--session-id'));
});

test('a question that slop mcp sends to the chat is shown, and the next message reaches the agent as its answer', async (t) => {
  const dir = tmp(t);
  const argsOut = join(dir, 'args.json');
  const modeFile = join(dir, 'mode');
  const { session, events } = sessionWith(t, fakeClaude(), { env: { FAKE_ARGS_OUT: argsOut, FAKE_MODE_FILE: modeFile } });

  writeFileSync(modeFile, 'ask');
  assert.equal((await session.send('a tank with a pump')).ok, true);
  assert.equal(readJson(argsOut).stdin, 'a tank with a pump');
  const types = events.map((e) => e.type);
  const at = types.indexOf('question');
  assert.deepEqual(events[at], { type: 'question', question: 'What must never happen?', choices: ['overflow', 'dry run'] });
  assert.equal(types[at - 1], 'tool_result', 'the question follows the result of its ask_user call');
  assert.ok(at < types.indexOf('turn_end'));
  assert.deepEqual(session.questions, [{ question: 'What must never happen?', choices: ['overflow', 'dry run'] }]);

  // The answer is the next message. The agent gets it with the question.
  writeFileSync(modeFile, 'ok');
  await session.send('the tank must never overflow');
  assert.equal(readJson(argsOut).stdin, [
    'The user answers the question you asked with ask_user.',
    'Question: What must never happen?',
    'Answer of the user: the tank must never overflow',
  ].join('\n'));
  assert.ok(readJson(argsOut).args.includes('--resume'), 'the same conversation');
  assert.deepEqual(session.questions, []);

  // One message answers it. The next one is a plain message again.
  await session.send('and now check it');
  assert.equal(readJson(argsOut).stdin, 'and now check it');
  assert.equal(events.filter((e) => e.type === 'question').length, 1, 'the turns that asked nothing open no question');

  // A new chat forgets an open question.
  writeFileSync(modeFile, 'ask');
  await session.send('again');
  await session.reset();
  writeFileSync(modeFile, 'ok');
  await session.send('hello');
  assert.equal(readJson(argsOut).stdin, 'hello');
});

test('an answer whose agent does not start leaves the question open', async (t) => {
  const dir = tmp(t);
  const argsOut = join(dir, 'args.json');
  const modeFile = join(dir, 'mode');
  const fake = fakeClaude();
  let command = null;
  const adapter = { ...fake, command: (turn) => ({ ...fake.command(turn), ...(command ? { command } : {}) }) };
  const { session, events } = sessionWith(t, adapter, { env: { FAKE_ARGS_OUT: argsOut, FAKE_MODE_FILE: modeFile } });
  writeFileSync(modeFile, 'ask');
  await session.send('a tank with a pump');

  // The agent CLI is gone: the answer reached nobody.
  command = join(dir, 'no-such-agent');
  events.length = 0;
  assert.equal((await session.send('the tank must never overflow')).ok, false);
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ['turn_start', 'question', 'error', 'turn_end']);
  assert.equal(session.questions.length, 1);

  // The next message is the answer again.
  command = null;
  writeFileSync(modeFile, 'ok');
  assert.equal((await session.send('it must never overflow')).ok, true);
  assert.ok(readJson(argsOut).stdin.endsWith('Question: What must never happen?\nAnswer of the user: it must never overflow'));
  assert.deepEqual(session.questions, []);
});

test('a spawn that throws still ends the turn', async (t) => {
  const bad = { name: 'bad', command: (turn) => ({ command: process.execPath, args: ['a\0b'], stdin: turn.text }), parseLine: () => [] };
  const { session, events } = sessionWith(t, bad);
  for (const text of ['one', 'two']) {
    assert.equal((await session.send(text)).ok, false);
    assert.equal(events.at(-1).type, 'turn_end');
    assert.match(events.at(-2).message, /could not start the agent/);
    assert.equal(session.busy, false);
  }
});

test('close() kills a turn whose processes ignore SIGTERM, grandchild included', { skip: process.platform === 'win32' }, async (t) => {
  const pidOut = join(tmp(t), 'pid');
  const { session } = sessionWith(t, fakeClaude(), { env: { FAKE_MODE: 'stubborn', FAKE_PID_OUT: pidOut } });
  const running = session.send('one');
  let pid = null;
  for (let i = 0; i < 200 && !pid; i++) {
    await new Promise((r) => setTimeout(r, 10));
    try {
      pid = Number(readFileSync(pidOut, 'utf8'));
    } catch {}
  }
  assert.ok(pid > 0, 'the fake started its grandchild');
  const t0 = Date.now();
  await session.close(200);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal((await running).ok, false);
  let alive = true;
  for (let i = 0; i < 100 && alive; i++) {
    try {
      process.kill(pid, 0);
      await new Promise((r) => setTimeout(r, 10));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, 'the grandchild is gone');
});

test('the agent gets only allowlisted environment variables', () => {
  const env = { PATH: '/bin', HOME: '/h', LC_ALL: 'C', ANTHROPIC_API_KEY: 'k', IDF_PATH: '/idf', QUINT: '/q', SLOP_ANYTHING: 's', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 'y' };
  assert.deepEqual(Object.keys(agentEnv(env)).sort(), ['HOME', 'IDF_PATH', 'LC_ALL', 'PATH', 'QUINT']);
  // The login of an agent CLI comes in only through its own adapter.
  assert.deepEqual(Object.keys(agentEnv(env, createClaudeAdapter().envPrefixes)).sort(), ['ANTHROPIC_API_KEY', 'HOME', 'IDF_PATH', 'LC_ALL', 'PATH', 'QUINT']);
});

test('session rejects an empty or oversized message', async (t) => {
  const { session } = sessionWith(t, fakeClaude());
  await assert.rejects(session.send('   '), /empty/);
  await assert.rejects(session.send('x'.repeat(20000)), /too long/);
  await assert.rejects(session.send(42), /text/);
});

// A second agent CLI with another output format. It comes in only through the registry.
function lineAdapter() {
  return {
    name: 'lines',
    command: (t) => ({
      command: process.execPath,
      args: ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log("SAY "+s);console.log("CALL generate");console.log("END ok")})'],
      stdin: t.text,
    }),
    parseLine(line) {
      const [kind, ...rest] = line.split(' ');
      const arg = rest.join(' ');
      if (kind === 'SAY') return [{ type: 'text', text: arg }];
      if (kind === 'CALL') return [{ type: 'tool_call', id: 'c1', server: 'slop', tool: arg, input: {} }];
      if (kind === 'END') return [{ type: 'done', ok: arg === 'ok' }];
      return [];
    },
  };
}

test('a second agent CLI plugs in through the registry without session changes', async (t) => {
  const reg = defaultRegistry();
  reg.register('lines', lineAdapter);
  assert.deepEqual(reg.names(), ['claude', 'lines']);
  const { session, events } = sessionWith(t, reg.create('lines'));
  assert.equal((await session.send('ping')).ok, true);
  assert.deepEqual(events.map((e) => e.type), ['turn_start', 'text', 'tool_call', 'done', 'turn_end']);
  assert.equal(events[1].text, 'ping');
  assert.equal(events[2].tool, 'generate');
});

// ---------- one session per project ----------

function poolWith(t, env = {}) {
  const root = tmp(t);
  const projects = ['tank', 'heater'].map((id) => ({ id, dir: join(root, id) }));
  for (const p of projects) mkdirSync(p.dir);
  const events = [];
  const waiting = [];
  const argsOut = join(root, 'args.json');
  const pool = createAgentPool({
    projects,
    adapter: fakeClaude(),
    slopBin: '/opt/slop',
    work: root,
    systemPromptPath: join(root, 'prompt.md'),
    allowedTools: TOOLS,
    env: { FAKE_ARGS_OUT: argsOut, ...env },
    onEvent(project, event) {
      events.push({ project, ...event });
      for (const w of waiting.filter((x) => x.project === project && x.type === event.type)) {
        waiting.splice(waiting.indexOf(w), 1);
        w.resolve(event);
      }
    },
  });
  t.after(() => pool.close(100));
  const next = (project, type) => new Promise((resolve) => waiting.push({ project, type, resolve }));
  // One turn of one project, from the message to turn_end. Returns what the fake CLI saw.
  async function turnOf(project, text) {
    const ended = next(project ?? projects[0].id, 'turn_end');
    pool.chat(project, text);
    assert.equal((await ended).ok, true);
    return readJson(argsOut);
  }
  return { pool, projects, events, next, turnOf };
}

test('two projects keep two sessions', async (t) => {
  const { pool, projects, events, turnOf } = poolWith(t);
  const tank1 = await turnOf('tank', 'tank one');
  const heater1 = await turnOf('heater', 'heater one');
  const tank2 = await turnOf('tank', 'tank two');
  const heater2 = await turnOf('heater', 'heater two');

  const tankId = argAfter(tank1.args, '--session-id');
  const heaterId = argAfter(heater1.args, '--session-id');
  assert.notEqual(tankId, heaterId, 'each project has its own conversation');
  assert.equal(argAfter(tank2.args, '--resume'), tankId, 'the tank resumes its own conversation');
  assert.equal(argAfter(heater2.args, '--resume'), heaterId, 'the heater resumes its own conversation');
  assert.notEqual(tank1.cwd, heater1.cwd, 'each project has its own working folder');
  assert.equal(tank2.cwd, tank1.cwd);

  // Each session runs `slop mcp` on the manifest of its own project.
  const manifest = (seen) => readJson(argAfter(seen.args, '--mcp-config')).mcpServers.slop.args[1];
  assert.equal(manifest(tank1), join(projects[0].dir, 'slop.toml'));
  assert.equal(manifest(heater1), join(projects[1].dir, 'slop.toml'));
  assert.equal(readJson(argAfter(tank1.args, '--mcp-config')).mcpServers.slop.command, '/opt/slop');

  assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => [e.project, e.text]), [
    ['tank', 'echo: tank one'],
    ['heater', 'echo: heater one'],
    ['tank', 'echo: tank two'],
    ['heater', 'echo: heater two'],
  ]);
  assert.equal(await turnOf(undefined, 'no project named').then((seen) => seen.cwd), tank1.cwd, 'the first project is the default');
  assert.throws(() => pool.chat('../etc', 'x'), /unknown project "\.\.\/etc", known projects: tank, heater/);
});

test('reset forgets the conversation of one project only, also in the middle of a turn', async (t) => {
  const { pool, next, turnOf } = poolWith(t);
  const tank1 = await turnOf('tank', 'one');
  const heater1 = await turnOf('heater', 'one');

  const wasReset = next('tank', 'reset');
  await pool.reset('tank');
  await wasReset;
  const tank2 = await turnOf('tank', 'two');
  assert.ok(!tank2.args.includes('--resume'), 'a new conversation after the reset');
  assert.notEqual(argAfter(tank2.args, '--session-id'), argAfter(tank1.args, '--session-id'));
  const heater2 = await turnOf('heater', 'two');
  assert.equal(argAfter(heater2.args, '--resume'), argAfter(heater1.args, '--session-id'), 'the other project keeps its conversation');

  // Two projects run turns at the same time. A reset ends only the turn of its own project.
  const hung = poolWith(t, { FAKE_MODE: 'hang' });
  const ended = hung.next('tank', 'turn_end');
  hung.pool.chat('tank', 'hangs');
  hung.pool.chat('heater', 'hangs too');
  assert.throws(() => hung.pool.chat('tank', 'again'), /busy/);
  assert.deepEqual([hung.pool.busy('tank'), hung.pool.busy('heater')], [true, true]);
  await hung.pool.reset('tank');
  assert.equal((await ended).ok, false);
  assert.deepEqual([hung.pool.busy('tank'), hung.pool.busy('heater')], [false, true]);
  assert.ok(hung.events.some((e) => e.project === 'tank' && e.type === 'error' && /the chat was reset/.test(e.message)));

  // A shutdown ends every turn. A message that arrives after it starts no new one.
  await hung.pool.close(100);
  assert.equal(hung.pool.busy('heater'), false);
  assert.throws(() => hung.pool.chat('tank', 'late'), /the app is shutting down/);
});

test('the hub routes chat, cancel and reset to the session of the project', async (t) => {
  const { pool, projects, next } = poolWith(t, { FAKE_MODE: 'hang' });
  const hub = createHub();
  handleAgentMessages(hub, { pool, projects });
  const replies = [];
  const browser = hub.connect({ send: (data) => replies.push(JSON.parse(data)) });
  const ask = async (m) => {
    await browser.message(JSON.stringify(m));
    return replies.at(-1);
  };

  assert.deepEqual(await ask({ type: 'chat', text: 'hi', project: 'heater', req: 1 }), { type: 'ok', req: 1 }, 'the reply does not wait for the turn');
  assert.deepEqual(hub.readStatus(), { agent: 'claude', projects: [{ id: 'tank', busy: false, questions: [] }, { id: 'heater', busy: true, questions: [] }] });
  assert.match((await ask({ type: 'chat', text: 'again', project: 'heater', req: 2 })).message, /busy/);
  assert.match((await ask({ type: 'chat', text: '  ', req: 3 })).message, /empty message/);
  assert.match((await ask({ type: 'chat', text: 'hi', project: 'nope', req: 4 })).message, /unknown project "nope"/);
  const ended = next('heater', 'turn_end');
  assert.deepEqual(await ask({ type: 'cancel', project: 'heater', req: 5 }), { type: 'ok', req: 5 });
  assert.equal((await ended).ok, false);
  assert.deepEqual(await ask({ type: 'reset', project: 'heater', req: 6 }), { type: 'ok', req: 6 });

  // Without the slop binary there is no pool. The chat says why.
  const off = createHub();
  handleAgentMessages(off, { pool: null, projects, off: 'slop binary not found' });
  const said = [];
  await off.connect({ send: (data) => said.push(JSON.parse(data)) }).message(JSON.stringify({ type: 'chat', text: 'hi' }));
  assert.deepEqual(said, [{ type: 'error', message: 'the agent is off: slop binary not found' }]);
  assert.deepEqual(off.readStatus(), { agent: null, projects: [{ id: 'tank', busy: false, questions: [] }, { id: 'heater', busy: false, questions: [] }] });
});
