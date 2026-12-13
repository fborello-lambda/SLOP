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
  for (const id of ['flash', 'larp', 'report']) assert.equal(stages[id].status, 'notyet');
  assert.equal(stages.spec.status, 'ready');
  assert.equal(stages.diagram.status, 'sample', 'the reference diagram is marked, not passed off as generated');
  assert.equal(stages.logic.status, 'todo', 'the plant of the bench is not generated');
  assert.equal(stages.logic.note, '1 of 2 generated');
  assert.equal(stages.hardware.status, 'todo');
  assert.equal(stages.build.status, 'todo');
  assert.equal(stages.proof.status, 'ready');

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
  assert.equal((await p.get('/api/stages')).diagram.status, 'ready');
});

test('the hardware stage lists the drawings and the hash of the build manifest', async (t) => {
  const p = project(t, {
    'slop.toml': TOML,
    'out/hardware/tank/board.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'out/hardware/tank/notes.txt': 'no',
    'out/tank/manifest.json': JSON.stringify({ hardware_sha256: HASH, merged: { file: 'tank_merged.bin', size: 5 } }),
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
