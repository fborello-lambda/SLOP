// Apply: a proposed file lands on disk only through an `apply` message of the user's browser, only on
// slop.toml and the spec files, never while the agent runs a turn, and `slop check` runs after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  const done = await applyFiles(dir, [{ path: SPEC, text: 'module system_v2 {}\n', base: null }, { path: 'slop.toml', text: 'spec = "quint/tank_pump/system_v2.qnt"\n', base: null }]);
  assert.deepEqual(done, [
    { path: SPEC, bytes: 20, sha256: sha('module system_v2 {}\n') },
    { path: 'slop.toml', bytes: 39, sha256: sha('spec = "quint/tank_pump/system_v2.qnt"\n') },
  ]);
  assert.equal(read(SPEC), 'module system_v2 {}\n');
  assert.deepEqual(readdirSync(join(dir, 'quint/tank_pump')), ['system_v2.qnt'], 'no temp file stays');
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

  for (const line of ['spec = "/abs/spec.qnt"', 'project = "..\\\\x"', "project = 'C:/x'", 'hardware = "a/../../b"', 'spec = ""', 'project = "firmware/../../x" # note']) {
    assert.throws(() => checkManifestPaths(`[x]\n${line}\n`), /relative path inside the project/, line);
  }
  checkManifestPaths('spec = "quint/tank_pump/system_v2.qnt"\r\nproject = "firmware/tank"\nname = "../x"\n');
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

function service(t, { busy = () => false, files = {}, check } = {}) {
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
  const apply = createApplyService({ hub, projects: [{ id: '.', dir: p.dir }, { id: 'other', dir: join(p.base, 'other') }], busy, check: check === undefined ? fakeCheck : check });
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
  assert.match((await s.send({ type: 'apply', files: [{ path: SPEC, text: 'four\n', base: sha('three\n') }] })).message, /shutting down/);
  assert.equal(s.read(SPEC), 'three\n');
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

  // A check that hangs ends at the timeout, with its child, and gives no verdict.
  const pidFile = join(base, 'pid');
  const hung = await runSlopCheck({ slopBin: fake('hang', `sleep 60 &\necho $! > ${pidFile}\nwait`), dir, timeoutMs: 300 }).promise;
  assert.equal(hung.ok, null);
  assert.match(hung.text, /timed out after 0 s\. It gave no verdict/);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 100 && existsSync(`/proc/${pid}`) && !/\bZ\b/.test(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1] ?? ''); i++) await new Promise((r) => setTimeout(r, 20));
  assert.throws(() => process.kill(pid, 0), 'the child of the check is gone');

  const run = runSlopCheck({ slopBin: fake('hang2', 'sleep 60'), dir });
  setTimeout(() => run.stop('the app is shutting down'), 50);
  assert.deepEqual(await run.promise, { ok: null, code: null, text: 'the app is shutting down. It gave no verdict.' });
});
