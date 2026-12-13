// The project data of the page: every stage has a status from disk, and no route reads a file outside
// the project folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createProjectApi } from '../server/project.mjs';
import { STAGES } from '../public/lib/stages.mjs';

const HASH = 'ab'.repeat(32);
const TOML = `spec = "quint/sys.qnt"
invariant = "safe"

[[node]]
name = "tank"
id = 1
target = "esp32c3"
lang = "c"
project = "firmware/tank"
hardware = "hardware/tank"

[bench]
id = 4
module = "plant"
target = "esp32s3"
project = "firmware/bench"
`;

function project(t, files) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slop-project-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'p');
  mkdirSync(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const api = createProjectApi({ projects: [{ id: '.', dir }] });
  const get = (path, query = {}) => api[path](new URL(`http://x${path}?${new URLSearchParams(query)}`));
  return { base, dir, get };
}

const is404 = (err) => err.status === 404;

test('every stage but the chat has a status from disk', async (t) => {
  const p = project(t, {
    'slop.toml': TOML,
    'quint/sys.qnt': 'module sys {\n  import tank.* from "./tank"\n}\n',
    'quint/tank.qnt': 'module tank {\n}\n',
    'firmware/tank/components/logic/logic.c': '// c\n',
    'firmware/tank/components/logic/logic.h': '// h\n',
    'out/proof.json': JSON.stringify({ backend: 'veil', spec: 'quint/sys.qnt', invariant: 'safe', scope: 'inductive, 3 nodes', result: 'proved', beta: true }),
  });
  const stages = await p.get('/api/stages');
  for (const s of STAGES.filter((x) => x.id !== 'chat')) assert.ok(stages[s.id]?.status, `${s.id} has a status`);
  assert.equal(stages.report.status, 'todo', 'no node has a signed report yet');
  assert.equal(stages.report.note, '0 of 1 reports signed, signature and board not checked until you run the check');
  assert.equal(stages.flash.status, 'todo', 'no node has a build yet');
  assert.equal(stages.spec.status, 'ondisk');
  assert.equal(stages.diagram.status, 'sample', 'the reference diagram is marked, not passed off as generated');
  assert.equal(stages.logic.status, 'todo', 'the plant of the bench is not generated');
  assert.equal(stages.logic.note, '1 of 2 generated');
  assert.equal(stages.hardware.status, 'todo');
  assert.equal(stages.build.status, 'todo');
  assert.deepEqual([stages.proof.status, stages.proof.text], ['pass', 'proved']);

  // The proof stage shows spec and scope as the file gives them.
  const proof = await p.get('/api/proof');
  assert.equal(proof.spec, 'quint/sys.qnt');
  assert.equal(proof.scope, 'inductive, 3 nodes');
  assert.equal(proof.beta, true);

  const spec = await p.get('/api/spec');
  assert.deepEqual(spec.files.map((f) => f.path), ['quint/sys.qnt', 'quint/tank.qnt']);
  const src = await p.get('/api/sources', { node: 'tank' });
  assert.deepEqual(src.files.map((f) => [f.role, f.path]), [
    ['spec', 'quint/tank.qnt'],
    ['logic', 'firmware/tank/components/logic/logic.c'],
    ['logic', 'firmware/tank/components/logic/logic.h'],
  ]);
});

test('a signed report on disk shows the Report stage on disk, never as checked', async (t) => {
  const p = project(t, { 'slop.toml': TOML, 'out/tank/report.json': '{}' });
  const stages = await p.get('/api/stages');
  assert.equal(stages.report.status, 'ondisk');
  assert.match(stages.report.note, /1 of 1 reports signed, signature and board not checked/);
});
test('a project without slop.toml still has a status for every stage', async (t) => {
  const p = project(t, {});
  const stages = await p.get('/api/stages');
  for (const s of STAGES.filter((x) => x.id !== 'chat')) assert.ok(stages[s.id]?.status, `${s.id} has a status`);
  await assert.rejects(p.get('/api/project'), is404);
  await assert.rejects(p.get('/api/proof'), is404);
});

test('generated diagrams replace the reference ones', async (t) => {
  const p = project(t, { 'slop.toml': TOML, 'out/gen/tank.dot': 'digraph tank {}', 'out/gen/Bad Name.dot': 'x' });
  assert.deepEqual(await p.get('/api/diagrams'), [{ name: 'tank', dot: 'digraph tank {}', sample: false }]);
  assert.equal((await p.get('/api/stages')).diagram.status, 'ondisk');
});

test('the proof and build stages say no more than the files do', async (t) => {
  const proofFile = (result) => JSON.stringify({ backend: 'veil', spec: 'quint/sys.qnt', invariant: 'safe', scope: 's', result });
  const p = project(t, { 'slop.toml': TOML, 'out/proof.json': proofFile('not_proved'), 'out/tank/manifest.json': '{}' });
  let stages = await p.get('/api/stages');
  assert.deepEqual([stages.proof.status, stages.proof.text], ['fail', 'not proved']);
  assert.equal((await p.get('/api/proof')).beta, undefined, 'a field the file does not give is not made up');
  assert.equal(stages.build.status, 'todo', 'an empty manifest is no build');
  assert.equal((await p.get('/api/build'))[0].built, false);

  for (const text of [proofFile('maybe'), 'null', '"x"', '{']) {
    writeFileSync(join(p.dir, 'out/proof.json'), text);
    assert.equal((await p.get('/api/stages')).proof.status, 'todo', text);
  }
  await assert.rejects(p.get('/api/proof'), is404, 'a proof file that does not parse is not an error of the server');

  writeFileSync(join(p.dir, 'out/tank/manifest.json'), JSON.stringify({ node: 'tank', spec_sha256: HASH, logic_sha256: HASH, merged: { file: 'tank_merged.bin', size: 5 } }));
  stages = await p.get('/api/stages');
  assert.equal(stages.build.status, 'ondisk');
  assert.match(stages.build.note, /not compared/);
});

test('a slop.toml that does not parse is reported as broken, not as missing', async (t) => {
  const p = project(t, { 'slop.toml': 'spec = "a.qnt\n[[node' });
  const info = await p.get('/api/project');
  assert.match(info.problem, /^slop\.toml does not parse/);
  assert.deepEqual(info.nodes, []);
  const stages = await p.get('/api/stages');
  for (const id of ['spec', 'logic', 'build']) assert.match(stages[id].note, /does not parse/);
  await assert.rejects(p.get('/api/spec'), is404);
});

test('a module name from slop.toml never becomes a pattern', async (t) => {
  const p = project(t, {
    'slop.toml': TOML.replace('module = "plant"', 'module = "(a+)+$"'),
    'quint/sys.qnt': `module ${'a'.repeat(40)}!\n`,
  });
  const started = Date.now();
  const src = await p.get('/api/sources', { node: 'bench' });
  assert.ok(Date.now() - started < 2000, 'no slow pattern runs');
  assert.equal(src.module, null);
  assert.deepEqual(src.files.filter((f) => f.role === 'spec'), []);
  assert.equal((await p.get('/api/project')).bench.module, null);
});

test('the hardware stage lists the drawings and the hash of the build manifest', async (t) => {
  const p = project(t, {
    'slop.toml': TOML,
    'out/hardware/tank/board.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'out/hardware/tank/notes.txt': 'no',
    'out/tank/manifest.json': JSON.stringify({ node: 'tank', spec_sha256: HASH, logic_sha256: HASH, hardware_sha256: HASH, merged: { file: 'tank_merged.bin', size: 5 } }),
  });
  assert.deepEqual(await p.get('/api/hardware'), [{ node: 'tank', hardware: 'hardware/tank', svgs: ['board.svg'], hardware_sha256: HASH }]);
  assert.deepEqual(await p.get('/api/hardware/svg', { node: 'tank', file: 'board.svg' }), { svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
  assert.equal((await p.get('/api/build'))[0].image.file, 'tank_merged.bin');

  writeFileSync(join(p.dir, 'out/tank/manifest.json'), JSON.stringify({ hardware_sha256: '<b>not a hash</b>' }));
  assert.equal((await p.get('/api/hardware'))[0].hardware_sha256, null);
});

test('no route reads outside the project folder', async (t) => {
  const p = project(t, {
    'slop.toml': TOML.replace('quint/sys.qnt', '../secret.qnt'),
    'out/hardware/tank/board.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  });
  writeFileSync(join(p.base, 'secret.qnt'), 'module secret {}\n');
  writeFileSync(join(p.base, 'secret.svg'), '<svg>secret</svg>');

  const spec = await p.get('/api/spec');
  assert.deepEqual(spec.files.map((f) => f.text), [null], 'a spec path that leaves the project is not read');
  assert.equal((await p.get('/api/stages')).spec.status, 'todo');

  for (const file of ['../../../secret.svg', '..%2Fsecret.svg', 'board.svg/../../../../secret.svg', '']) {
    await assert.rejects(p.get('/api/hardware/svg', { node: 'tank', file }), is404, file);
  }
  await assert.rejects(p.get('/api/hardware/svg', { node: 'nobody', file: 'board.svg' }), is404);
  await assert.rejects(p.get('/api/sources', { node: '../tank' }), is404);
  await assert.rejects(p.get('/api/project', { project: 'other' }), is404);

  // A link inside out/ must not show a file from outside.
  try {
    symlinkSync(join(p.base, 'secret.svg'), join(p.dir, 'out/hardware/tank/link.svg'));
    symlinkSync(p.base, join(p.dir, 'out/gen'));
  } catch (err) {
    if (err.code === 'EPERM') return t.diagnostic('no symlinks on this machine: link checks not run');
    throw err;
  }
  await assert.rejects(p.get('/api/hardware/svg', { node: 'tank', file: 'link.svg' }), is404);
  writeFileSync(join(p.base, 'tank.dot'), 'digraph secret {}');
  assert.ok((await p.get('/api/diagrams')).every((d) => d.sample), 'out/gen as a link is not followed');
});
