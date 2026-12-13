// Apply: a proposed file lands on disk only through an `apply` message of the user's browser, only on
// slop.toml and the spec files, never while the agent runs a turn, and `slop check` runs after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApplyService, runSlopCheck } from '../server/apply.mjs';
import { applyFiles, checkManifestPaths, MAX_FILE_BYTES, MAX_FILES, readProjectFile } from '../server/files.mjs';
import { createHub } from '../server/hub.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const SPEC = 'quint/tank_pump/system_v2.qnt';

function project(t, files = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slop-apply-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'p');
  mkdirSync(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return { base, dir, read: (rel) => readFileSync(join(dir, rel), 'utf8') };
}

test('Apply writes only slop.toml and spec files, never a generated file', async (t) => {
  const { dir, read } = project(t, { 'firmware/tank/main/logic.c': 'generated\n' });
  const mine = 'quint/tank_pump/notes.0123456789ab.tmp'; // a file of the user that looks like a temp file
  for (const path of [
    'firmware/tank/main/logic.c',
    'firmware/tank/main/pins.h',
    'quint/traces/v1.itf.json',
    'quint/traces/x.qnt',
    'quint/tank_pump/plant.dot',
    'quint/system.qnt',
    'quint/tank_pump/sub/system.qnt',
    'quint/tank_pump/../../slop.toml',
    '../slop.toml',
    '/etc/passwd',
    'Slop.toml',
    'out/tank/manifest.json',
    'AGENTS.md',
    '.githooks/pre-push',
    'quint/tank_pump/System.qnt',
    'quint\\tank_pump\\system.qnt',
    '',
    null,
    7,
  ]) {
    await assert.rejects(applyFiles(dir, [{ path, text: 'x\n', base: null }]), /path not allowed/, String(path));
    if (typeof path === 'string' && path) await assert.rejects(readProjectFile(dir, path), /path not allowed/, path);
  }
  assert.equal(read('firmware/tank/main/logic.c'), 'generated\n');
  assert.deepEqual(readdirSync(dir), ['firmware']);
  mkdirSync(join(dir, 'quint/tank_pump'), { recursive: true });
  writeFileSync(join(dir, mine), 'keep me\n');

  const done = await applyFiles(dir, [{ path: SPEC, text: 'module system_v2 {}\n', base: null }, { path: 'slop.toml', text: 'spec = "quint/tank_pump/system_v2.qnt"\n', base: null }]);
  assert.deepEqual(done, [
    { path: SPEC, bytes: 20, sha256: sha('module system_v2 {}\n') },
    { path: 'slop.toml', bytes: 39, sha256: sha('spec = "quint/tank_pump/system_v2.qnt"\n') },
  ]);
  assert.equal(read(SPEC), 'module system_v2 {}\n');
  assert.deepEqual(readdirSync(join(dir, 'quint/tank_pump')), ['notes.0123456789ab.tmp', 'system_v2.qnt'], 'no temp file stays, and no other file goes');
  assert.equal(read(mine), 'keep me\n');
});

test('Apply refuses bad input before it writes anything', async (t) => {
  const { dir } = project(t);
  const good = { path: SPEC, text: 'module a {}\n', base: null };
  const cases = [
    [undefined, /at least one file/],
    [[], /at least one file/],
    [Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ ...good, path: `quint/s/f${i}.qnt` })), /at most 20 files/],
    [[good, { ...good }], /appears twice/],
    [[{ ...good, text: 7 }], /text must be a string/],
    [[{ ...good, text: 'a\0b' }], /NUL byte/],
    [[{ ...good, text: 'x'.repeat(MAX_FILE_BYTES + 1) }], /file too large/],
    [[{ path: SPEC, text: 'x' }], /base must be/],
    [[{ ...good, base: 'abc' }], /base must be/],
    [[good, { path: 'slop.toml', text: 'spec = "../other/spec.qnt"\n', base: null }], /must be a relative path inside the project/],
  ];
  for (const [files, why] of cases) await assert.rejects(applyFiles(dir, files), why);
  assert.deepEqual(readdirSync(dir), []);

  // The manifest is parsed, so no way of writing a key gets a path out of the project.
  for (const toml of [
    'spec = "/abs/spec.qnt"',
    'spec = ""',
    'spec = 7',
    'spec = """/etc/passwd"""',
    '"spec" = "/abs/x.qnt"',
    "spec = '''../x.qnt'''",
    'spec = ".." # "',
    '[[node]]\nproject = "..\\\\x"',
    "[[node]]\nproject = 'C:/x'",
    '[[node]]\nname = "a"\n[[node]]\nproject = "firmware/../../x" # note',
    'node = [{ project = "../x" }]',
    '[bench]\nhardware = "a/../../b"',
    'bench.project = "/abs"',
  ]) {
    assert.throws(() => checkManifestPaths(`${toml}\n`), /must be a relative path inside the project/, toml);
  }
  assert.throws(() => checkManifestPaths('spec = "a.qnt\n[[node]\n'), /slop\.toml does not parse: /);
  checkManifestPaths('spec = "quint/tank_pump/system_v2.qnt"\r\n[[node]]\nname = "../x"\nproject = "firmware/tank"\nhardware = "hardware/tank"\n[bench]\nproject = "firmware/bench"\n');
  checkManifestPaths('');
});

test('Apply writes only over the file that the diff showed', async (t) => {
  const { dir, read } = project(t, { [SPEC]: 'old\n', 'slop.toml': 'a = 1\n' });
  const shown = await readProjectFile(dir, SPEC);
  assert.deepEqual(shown, { path: SPEC, exists: true, text: 'old\n', sha256: sha('old\n') });
  assert.deepEqual(await readProjectFile(dir, 'quint/tank_pump/new.qnt'), { path: 'quint/tank_pump/new.qnt', exists: false, text: '', sha256: null });

  // Somebody edits the spec after the diff was made. Nothing is written, also not the other file.
  writeFileSync(join(dir, SPEC), 'edited by hand\n');
  const files = [{ path: 'slop.toml', text: 'a = 2\n', base: sha('a = 1\n') }, { path: SPEC, text: 'new\n', base: shown.sha256 }];
  await assert.rejects(applyFiles(dir, files), (err) => err.stale === true && /system_v2\.qnt changed on disk after the diff was made\. Nothing was written/.test(err.message));
  assert.equal(read(SPEC), 'edited by hand\n');
  assert.equal(read('slop.toml'), 'a = 1\n');
  await assert.rejects(applyFiles(dir, [{ path: SPEC, text: 'new\n', base: null }]), /exists now, but the diff showed a new file/);
  await assert.rejects(applyFiles(dir, [{ path: 'quint/tank_pump/gone.qnt', text: 'new\n', base: sha('x') }]), /is gone from the disk/);

  files[1].base = sha('edited by hand\n');
  await applyFiles(dir, files);
  assert.equal(read(SPEC), 'new\n');
  assert.equal(read('slop.toml'), 'a = 2\n');
});

test('Apply does not read or write through a symlink', { skip: process.platform === 'win32' }, async (t) => {
  const { base, dir } = project(t, { 'quint/keep.txt': '' });
  mkdirSync(join(base, 'outside'));
  writeFileSync(join(base, 'outside/secret.qnt'), 'secret\n');
  symlinkSync(join(base, 'outside'), join(dir, 'quint/linked'));
  symlinkSync(join(base, 'outside/secret.qnt'), join(dir, 'slop.toml'));
  await assert.rejects(readProjectFile(dir, 'quint/linked/secret.qnt'), /symlink/);
  await assert.rejects(readProjectFile(dir, 'slop.toml'), /symlink/);
  await assert.rejects(applyFiles(dir, [{ path: 'quint/linked/new.qnt', text: 'x\n', base: null }]), /symlink/);
  await assert.rejects(applyFiles(dir, [{ path: 'slop.toml', text: 'x = 1\n', base: null }]), /symlink/);
  assert.deepEqual(readdirSync(join(base, 'outside')), ['secret.qnt']);
  assert.equal(readFileSync(join(base, 'outside/secret.qnt'), 'utf8'), 'secret\n');
});

function service(t, { busy = () => false, files = {}, check, write } = {}) {
  const p = project(t, files);
  const hub = createHub();
  const sent = [];
  const conn = hub.connect({ send: (data) => sent.push(JSON.parse(data)) });
  const checks = [];
  const fakeCheck = ({ dir }) => {
    let resolve;
    const run = { dir, stopped: null, promise: new Promise((r) => (resolve = r)), stop: (why) => ((run.stopped = why), resolve({ ok: null, code: null, text: why })), end: (result) => resolve(result) };
    checks.push(run);
    return run;
  };
  const apply = createApplyService({ hub, projects: [{ id: '.', dir: p.dir }, { id: 'other', dir: join(p.base, 'other') }], busy, check: check === undefined ? fakeCheck : check, ...(write ? { write } : {}) });
  const send = async (msg) => {
    sent.length = 0;
    await conn.message(JSON.stringify({ req: 1, ...msg }));
    return sent.find((m) => m.req === 1);
  };
  const tick = () => new Promise((r) => setImmediate(r));
  return { ...p, hub, sent, send, checks, apply, tick };
}

test('a proposed spec lands on disk only after an apply message, and slop check runs after it', async (t) => {
  const s = service(t, { files: { [SPEC]: 'old\n' } });
  assert.equal(s.read(SPEC), 'old\n');
  assert.equal(s.checks.length, 0);

  const reply = await s.send({ type: 'apply', project: '.', files: [{ path: SPEC, text: 'new\n', base: sha('old\n') }] });
  assert.deepEqual(reply, { type: 'ok', req: 1, files: [{ path: SPEC, bytes: 4, sha256: sha('new\n') }] });
  assert.equal(s.read(SPEC), 'new\n');
  assert.deepEqual(s.sent.filter((m) => m.req === undefined), [
    { type: 'files', project: '.', files: [{ path: SPEC, bytes: 4, sha256: sha('new\n') }] },
    { type: 'check', project: '.', state: 'running' },
  ]);
  assert.equal(s.checks.length, 1);
  assert.equal(s.checks[0].dir, s.dir);

  s.sent.length = 0;
  s.checks[0].end({ ok: false, code: 1, text: 'slop: invariant `safe` is violated' });
  await s.tick();
  assert.deepEqual(s.sent, [{ type: 'check', project: '.', state: 'done', ok: false, code: 1, text: 'slop: invariant `safe` is violated' }]);
});

test('Apply is refused while the agent of that project runs a turn', async (t) => {
  let busy = ['.'];
  const s = service(t, { busy: (id) => busy.includes(id), files: { [SPEC]: 'old\n' } });
  const files = [{ path: SPEC, text: 'new\n', base: sha('old\n') }];
  assert.deepEqual(await s.send({ type: 'apply', project: '.', files }), { type: 'error', req: 1, message: 'the agent is busy: apply the files after the turn ends' });
  assert.equal(s.read(SPEC), 'old\n');
  assert.equal(s.checks.length, 0);
  assert.match((await s.send({ type: 'apply', project: 'nope', files })).message, /unknown project "nope"/);

  // A turn of another project does not block this one.
  busy = ['other'];
  assert.equal((await s.send({ type: 'apply', project: '.', files })).type, 'ok');
  assert.equal(s.read(SPEC), 'new\n');
});

test('a refused apply runs no check, and a newer apply replaces the running check', async (t) => {
  const s = service(t, { files: { [SPEC]: 'old\n' } });
  const stale = await s.send({ type: 'apply', files: [{ path: SPEC, text: 'new\n', base: null }] });
  assert.match(stale.message, /exists now/);
  assert.equal(s.checks.length, 0);
  assert.deepEqual(s.sent.filter((m) => m.req === undefined), []);

  await s.send({ type: 'apply', files: [{ path: SPEC, text: 'one\n', base: sha('old\n') }] });
  await s.send({ type: 'apply', files: [{ path: SPEC, text: 'two\n', base: sha('one\n') }] });
  assert.equal(s.checks.length, 2);
  assert.equal(s.checks[0].stopped, 'a newer Apply replaced this check');
  s.sent.length = 0;
  await s.tick();
  assert.deepEqual(s.sent, [], 'the replaced check reports nothing');
  s.checks[1].end({ ok: true, code: 0, text: 'slop: invariant `safe` holds' });
  await s.tick();
  assert.deepEqual(s.sent, [{ type: 'check', project: '.', state: 'done', ok: true, code: 0, text: 'slop: invariant `safe` holds' }]);

  // Shutdown stops a running check.
  await s.send({ type: 'apply', files: [{ path: SPEC, text: 'three\n', base: sha('two\n') }] });
  await s.apply.close();
  assert.equal(s.checks[2].stopped, 'the app is shutting down');
  assert.equal(s.checks.length, 3);
  assert.match((await s.send({ type: 'apply', files: [{ path: SPEC, text: 'four\n', base: sha('three\n') }] })).message, /shutting down/);
  assert.equal(s.read(SPEC), 'three\n');
});

test('a write that fails halfway says what changed, and the check still runs on the disk', async (t) => {
  const OTHER = 'quint/tank_pump/plant.qnt';
  const failSecond = (dir, files) => {
    let n = 0;
    return applyFiles(dir, files, {
      renameFile: async (from, to) => {
        if (++n === 2) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        renameSync(from, to);
      },
    });
  };
  const s = service(t, { files: { [SPEC]: 'old\n', [OTHER]: 'old plant\n' }, write: failSecond });
  const reply = await s.send({ type: 'apply', files: [{ path: SPEC, text: 'new\n', base: sha('old\n') }, { path: OTHER, text: 'new plant\n', base: sha('old plant\n') }] });
  assert.equal(reply.type, 'error');
  assert.equal(reply.message, `could not write ${OTHER} (EPERM). Written before that: ${SPEC}. Not written: ${OTHER}`);
  assert.equal(s.read(SPEC), 'new\n');
  assert.equal(s.read(OTHER), 'old plant\n');
  assert.deepEqual(readdirSync(join(s.dir, 'quint/tank_pump')), ['plant.qnt', 'system_v2.qnt'], 'no temp file stays');
  // The browsers learn what is on disk now, and slop check runs on it.
  assert.deepEqual(s.sent.filter((m) => m.req === undefined), [
    { type: 'files', project: '.', files: [{ path: SPEC, bytes: 4, sha256: sha('new\n') }] },
    { type: 'check', project: '.', state: 'running' },
  ]);
  assert.equal(s.checks.length, 1);

  // A temp file that cannot be written changes nothing.
  const blocked = service(t, { files: { [SPEC]: 'old\n' } });
  if (process.platform === 'win32' || process.getuid() === 0) return; // a read-only folder stops nobody there
  const locked = join(blocked.dir, 'quint/locked');
  mkdirSync(locked);
  chmodSync(locked, 0o555);
  try {
    const refused = await blocked.send({ type: 'apply', files: [{ path: SPEC, text: 'new\n', base: sha('old\n') }, { path: 'quint/locked/a.qnt', text: 'a\n', base: null }] });
    assert.match(refused.message, /could not write a temp file \(EACCES\)\. Nothing was written/);
    assert.equal(blocked.read(SPEC), 'old\n');
    assert.deepEqual(readdirSync(join(blocked.dir, 'quint/tank_pump')), ['system_v2.qnt']);
    assert.equal(blocked.checks.length, 0);
  } finally {
    chmodSync(locked, 0o755);
  }
});

test('without a slop binary the files are written and the page learns that no check ran', async (t) => {
  const s = service(t, { check: null });
  assert.equal((await s.send({ type: 'apply', files: [{ path: SPEC, text: 'new\n', base: null }] })).type, 'ok');
  const check = s.sent.find((m) => m.type === 'check');
  assert.equal(check.ok, null);
  assert.match(check.text, /slop check did not run: the slop binary was not found/);
});

test('/api/file gives the file on disk for the diff', async (t) => {
  const s = service(t, { files: { [SPEC]: 'old\n' } });
  const get = (query) => s.apply.api['/api/file'](new URL(`http://x/api/file?${new URLSearchParams(query)}`));
  assert.deepEqual(await get({ path: SPEC }), { path: SPEC, exists: true, text: 'old\n', sha256: sha('old\n') });
  assert.deepEqual(await get({ project: '.', path: 'slop.toml' }), { path: 'slop.toml', exists: false, text: '', sha256: null });
  await assert.rejects(get({ path: 'firmware/tank/main/logic.c' }), (err) => err.status === 400 && /path not allowed/.test(err.message));
  await assert.rejects(get({}), (err) => err.status === 400);
  await assert.rejects(get({ project: 'nope', path: SPEC }), (err) => err.status === 404);
});

test('runSlopCheck runs `slop check` of the project and reports its exit code', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, base } = project(t, { 'slop.toml': '' });
  const fake = (name, script) => {
    const p = join(base, name);
    writeFileSync(p, `#!/bin/sh\n${script}\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const args = join(base, 'args');
  const ok = await runSlopCheck({ slopBin: fake('ok', `echo "$@" > ${args}; pwd >> ${args}; echo holds; echo note >&2`), dir }).promise;
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.text.split('\n').sort(), ['holds', 'note']);
  assert.deepEqual(readFileSync(args, 'utf8').trim().split('\n'), [`--config ${join(dir, 'slop.toml')} check`, dir]);

  const failed = await runSlopCheck({ slopBin: fake('fail', 'echo violated; exit 1'), dir }).promise;
  assert.deepEqual(failed, { ok: false, code: 1, text: 'violated' });

  const missing = await runSlopCheck({ slopBin: join(base, 'no-such-slop'), dir }).promise;
  assert.equal(missing.ok, null);
  assert.match(missing.text, /could not start slop check/);

  // A check that hangs ends at the timeout and gives no verdict. The timer starts at the spawn, so
  // this part asks for nothing from the script: a slow shell start cannot change the result.
  const hung = await runSlopCheck({ slopBin: fake('hang', 'sleep 60'), dir, timeoutMs: 300 }).promise;
  assert.equal(hung.ok, null);
  assert.match(hung.text, /timed out after 0 s\. It gave no verdict/);
  // Ending a check ends its child too. The test waits until the script has written the pid of its
  // child, so it does not race the shell start, and only then ends the check.
  const pidFile = join(base, 'pid');
  const group = runSlopCheck({ slopBin: fake('hang-child', `sleep 60 &\necho $! > ${pidFile}\nwait`), dir });
  let ended;
  let pid;
  let giveUp;
  try {
    for (let i = 0; i < 500 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(pidFile), 'the script started its child');
    // `echo` creates the file before it writes: wait for the digits.
    for (let i = 0; i < 500 && !/^\d+\s*$/.test(readFileSync(pidFile, 'utf8')); i++) await new Promise((r) => setTimeout(r, 20));
    pid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0, 'the pid was written');
    group.stop('the test ends the check');
    // If the child outlived the check it would hold the pipes open and the promise would never settle.
    ended = await Promise.race([group.promise, new Promise((r) => { giveUp = setTimeout(() => r('hung'), 5000); })]);
  } finally {
    // Whatever happened above, no script and no `sleep 60` stays behind to hold the runner open.
    clearTimeout(giveUp);
    group.kill();
  }
  assert.notEqual(ended, 'hung', 'ending the check also ends its child, so the check settles');
  assert.deepEqual(ended, { ok: null, code: null, text: 'the test ends the check. It gave no verdict.' });
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 150 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(alive(), false, 'the child of the check is gone');

  const run = runSlopCheck({ slopBin: fake('hang2', 'sleep 60'), dir });
  setTimeout(() => run.stop('the app is shutting down'), 50);
  assert.deepEqual(await run.promise, { ok: null, code: null, text: 'the app is shutting down. It gave no verdict.' });
});
