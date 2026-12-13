// The decisions of the page that need no browser: the status of every stage, and the link state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, STATUS_TEXT, initialResults, reduceResults, stageViews } from '../public/lib/stages.mjs';
import { afterClose, retryDelay } from '../public/lib/connection.mjs';
import { sanitizeSvgText, unsafeAttribute } from '../public/lib/diagram.mjs';

const call = (id, tool, input = {}) => ({ type: 'agent', event: { type: 'tool_call', id, server: 'slop', tool, input } });
const result = (id, ok, text) => ({ type: 'agent', event: { type: 'tool_result', id, ok, text } });
const run = (msgs, opts) => msgs.reduce((s, m) => reduceResults(s, m, opts), initialResults());
const statusOf = (views, id) => views.find((v) => v.id === id).status;

test('every stage always has a status, and a stage with no backend says not yet', () => {
  for (const [disk, agent] of [[null, null], [{}, 'claude']]) {
    const views = stageViews(disk, initialResults(), { agent });
    assert.deepEqual(views.map((v) => v.id), ['chat', 'diagram', 'spec', 'logic', 'hardware', 'build', 'flash', 'larp', 'proof', 'report']);
    for (const v of views) {
      assert.ok(STATUS_TEXT[v.status], `${v.id}: ${v.status}`);
      assert.equal(v.text, STATUS_TEXT[v.status]);
    }
    for (const s of STAGES.filter((x) => x.notYet)) assert.equal(views.find((v) => v.id === s.id).text, 'not yet');
  }
  assert.equal(statusOf(stageViews(null, initialResults(), { agent: null }), 'chat'), 'off');
  // The backend may give the words of a status. A result of this chat still wins.
  const disk = { proof: { status: 'fail', text: 'not proved', note: 'beta' }, spec: { status: 'ondisk', note: 'a.qnt' } };
  assert.equal(stageViews(disk, initialResults()).find((v) => v.id === 'proof').text, 'not proved');
  assert.equal(stageViews(disk, initialResults()).find((v) => v.id === 'spec').text, 'on disk');
  assert.equal(stageViews(disk, run([call('a', 'check'), result('a', true, 'check: holds')])).find((v) => v.id === 'spec').text, 'done');
  assert.equal(stageViews(null, initialResults()).find((v) => v.id === 'proof').beta, true);
});

test('a tool result sets its stage, and a new result turns the later ones stale', () => {
  const first = [call('a', 'check'), result('a', true, 'check: holds'), call('b', 'generate')];
  let views = stageViews({ logic: { status: 'ready', note: '4 of 4 generated' } }, run(first));
  assert.equal(statusOf(views, 'spec'), 'pass');
  assert.equal(statusOf(views, 'logic'), 'running');
  const s = run([...first, result('b', true, 'generate: written'), call('c', 'build'), result('c', false, 'build: failed'), call('d', 'check'), result('d', true, 'check: holds')]);
  views = stageViews(null, s);
  assert.equal(statusOf(views, 'spec'), 'pass');
  assert.equal(statusOf(views, 'logic'), 'stale');
  assert.equal(statusOf(views, 'build'), 'stale');
});

test('a check of another spec, a trace and a stub tool do not set the result of a stage', () => {
  const opts = { projectSpec: 'quint/tank_pump/system_v2.qnt' };
  let s = run([call('a', 'check', { spec: './quint/tank_pump/system_v1.qnt' }), result('a', false, 'check: violated')], opts);
  const spec = stageViews({ spec: { status: 'ondisk', note: 'the file' } }, s).find((v) => v.id === 'spec');
  assert.equal(spec.status, 'ondisk');
  assert.match(spec.note, /check on quint\/tank_pump\/system_v1\.qnt: violated/);

  // While the page does not know the project spec, a check that names a spec cannot count for the project.
  s = run([call('a', 'check', { spec: 'quint/other.qnt' }), result('a', true, 'check: holds')], { projectSpec: null });
  assert.equal(statusOf(stageViews(null, s), 'spec'), 'todo');
  s = run([call('a', 'check'), result('a', true, 'check: holds')], { projectSpec: null });
  assert.equal(statusOf(stageViews(null, s), 'spec'), 'pass');

  // A tool name that is a property of every object is no tool of a stage.
  s = run([call('a', 'constructor'), result('a', true, 'constructor: ok')], opts);
  assert.deepEqual(s, initialResults());

  s = run([call('a', 'trace'), result('a', false, 'trace: holds')], opts);
  assert.equal(statusOf(stageViews(null, s), 'spec'), 'todo');

  s = run([call('a', 'report_verify'), result('a', false, 'report_verify is not implemented yet')], opts);
  assert.deepEqual(s.results, {});

  // A host replay belongs to the LARP stage.
  s = run([call('a', 'replay_host'), result('a', true, 'replay_host: matches')], opts);
  const larp = stageViews(null, s).find((v) => v.id === 'larp');
  assert.notEqual(larp.text, 'not yet');
  assert.match(larp.note, /matches/);
});

test('a question of the agent shows on the chat stage until the user answers', () => {
  const event = (e) => ({ type: 'agent', event: e });
  // The ask_user call itself is no result of a stage, and turns nothing stale.
  let s = run([call('a', 'check'), result('a', true, 'check: holds'), call('q', 'ask_user', { question: 'How high?' }), result('q', true, 'ask_user: asked_in_chat')]);
  assert.deepEqual(Object.keys(s.results), ['spec']);
  assert.equal(s.results.spec.status, 'pass');
  assert.equal(statusOf(stageViews(null, s, { agent: 'claude' }), 'chat'), 'ready');

  s = reduceResults(s, event({ type: 'question', question: 'How high?', choices: [] }));
  const chat = stageViews(null, s, { agent: 'claude' }).find((v) => v.id === 'chat');
  assert.deepEqual([chat.status, chat.text], ['asking', 'asks you']);
  // The end of the turn and a lost connection keep the question open.
  s = reduceResults(reduceResults(s, event({ type: 'turn_end' })), { type: 'reconnected' });
  assert.equal(s.asking, true);
  // The answer is the next message, which starts a turn.
  s = reduceResults(s, event({ type: 'turn_start' }));
  assert.equal(statusOf(stageViews(null, s, { agent: 'claude' }), 'chat'), 'ready');
  assert.equal(s.results.spec.status, 'pass');
});

test('a turn that ends, a lost connection or a new chat leaves no stage running', () => {
  const s = run([call('a', 'check'), result('a', true, 'check: holds'), call('b', 'build')]);
  assert.equal(s.results.build.status, 'running');
  for (const msg of [{ type: 'reconnected' }, { type: 'agent', event: { type: 'turn_end' } }]) {
    const again = reduceResults(s, msg);
    assert.equal(again.results.build, undefined, msg.type);
    assert.equal(again.results.spec.status, 'pass');
    assert.deepEqual(again.calls, {});
    assert.equal(again.asking, false);
  }
  // A late result of the cut call does not bring the stage back.
  const late = reduceResults(reduceResults(s, { type: 'agent', event: { type: 'turn_end' } }), result('b', true, 'build: ok'));
  assert.equal(late.results.build, undefined);
  assert.deepEqual(reduceResults(s, { type: 'agent', event: { type: 'reset' } }), initialResults());
});

test('an Apply turns every result stale, and the slop check after it sets the spec stage', () => {
  const s = run([call('a', 'check'), result('a', true, 'check: holds'), call('b', 'generate'), result('b', true, 'generate: written'), call('c', 'build'), result('c', false, 'build: failed'), call('d', 'larp')]);
  const written = reduceResults(s, { type: 'files', project: '.', files: [{ path: 'slop.toml', bytes: 3, sha256: 'x' }] });
  for (const id of ['spec', 'logic', 'build']) assert.equal(written.results[id].status, 'stale', id);
  assert.equal(written.results.larp.status, 'running', 'a stage with no result yet keeps its status');
  assert.deepEqual(written.calls, s.calls);
  // With no result to turn stale the state stays the same object, so the page draws nothing again.
  assert.equal(reduceResults(written, { type: 'files', files: [] }), written);
  assert.equal(reduceResults(initialResults(), { type: 'files', files: [] }).results.spec, undefined);

  const running = reduceResults(written, { type: 'check', project: '.', state: 'running' });
  assert.equal(statusOf(stageViews(null, running), 'spec'), 'running');
  assert.equal(running.results.logic.status, 'stale');

  const holds = reduceResults(running, { type: 'check', state: 'done', ok: true, code: 0, text: 'ok' });
  assert.deepEqual(holds.results.spec, { status: 'pass', verdict: 'holds', note: 'slop check after Apply' });
  const failed = reduceResults(running, { type: 'check', state: 'done', ok: false, code: 1, text: 'violated' });
  assert.deepEqual(failed.results.spec, { status: 'fail', verdict: 'failed', note: 'slop check after Apply' });
  // A new result of the spec stage turns the later ones stale, as a tool result does.
  const fresh = run([call('a', 'generate'), result('a', true, 'generate: written'), { type: 'check', state: 'running' }, { type: 'check', state: 'done', ok: true }]);
  assert.equal(fresh.results.spec.status, 'pass');
  assert.equal(fresh.results.logic.status, 'stale');

  // No verdict: the stage stops running and shows what is on disk, with a note. The old "holds" is gone.
  const none = reduceResults(running, { type: 'check', state: 'done', ok: null, code: null, text: 'timed out' });
  const spec = stageViews({ spec: { status: 'ondisk', note: 'a.qnt' } }, none).find((v) => v.id === 'spec');
  assert.equal(spec.status, 'ondisk');
  assert.equal(spec.note, 'slop check after Apply: no verdict, a.qnt');
  // The backend sends only "done" when it has no slop binary. The stale result stays stale.
  const noBinary = reduceResults(written, { type: 'check', state: 'done', ok: null, text: 'slop check did not run' });
  assert.equal(noBinary.results.spec.status, 'stale');
  assert.match(noBinary.results.spec.note, /no verdict/);
  assert.equal(statusOf(stageViews(null, reduceResults(initialResults(), { type: 'check', state: 'done', ok: null })), 'spec'), 'todo');
});

test('a closed link asks for a new launch link only when the session is gone', () => {
  assert.equal(afterClose(401), 'session');
  for (const status of [200, 500, null]) assert.equal(afterClose(status), 'retry');
  assert.ok(retryDelay(0) > 0);
  assert.ok(retryDelay(50) >= retryDelay(0));
  assert.equal(retryDelay(50), retryDelay(500), 'the delay has a ceiling');
});

test('a drawn diagram carries no script and no link', () => {
  const dirty = [
    '<svg onload="x()"><a href="javascript:alert(1)">n</a><g onclick=\'y()\'/></svg>',
    '<svg><a xlink:href="&#106;avascript:alert(1)" target="_top"><text>label</text></a></svg>',
    '<svg><a href="java&#9;script:alert(1)"><text>label</text></a></svg>',
    '<svg><a HREF=https://evil.example/login TARGET=_top><text>label</text></a></svg>',
  ];
  for (const svg of dirty) {
    const clean = sanitizeSvgText(svg);
    assert.doesNotMatch(clean, /onload|onclick|href|target|script:|evil/i, svg);
  }
  assert.match(sanitizeSvgText(dirty[1]), /<text>label<\/text>/, 'the text between the tags stays');
  assert.equal(sanitizeSvgText('<svg><text x="1">href="a" onclick</text></svg>'), '<svg><text x="1">href="a" onclick</text></svg>');
  for (const name of ['href', 'xlink:href', 'target', 'onclick', 'ONLOAD']) assert.ok(unsafeAttribute(name), name);
  for (const name of ['id', 'd', 'font-size', 'points', 'transform', 'offset', 'orient']) assert.ok(!unsafeAttribute(name), name);
});
