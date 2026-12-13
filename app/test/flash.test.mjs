// The Flash stage (#42): which board the browser may flash, which image, and the checks of the chip
// and the MD5. The backend serves only the image the manifest describes, and never one for the bench.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BENCH_REFUSED, NO_WEB_SERIAL, checkChip, checkSha256, toHex, checkMd5, flashPlan, looksLikeBench, mergedImage, percent, webSerialProblem } from '../public/lib/flash.mjs';
import { createFlashApi } from '../server/flash.mjs';
import { createProjectApi } from '../server/project.mjs';

const MD5 = 'c8feacee9b7ca8358bc236af2cb26fb5';
const tank = { kind: 'node', name: 'tank', target: 'esp32c3' };
const bench = { kind: 'bench', name: 'bench', target: 'esp32s3' };
// The shape that `slop build` writes (cli/src/build.rs), trimmed.
const manifest = (over = {}) => ({
  version: 1, node: 'tank', target: 'esp32c3', idf_version: 'v5.5.6',
  merged: { role: 'merged', file: 'slop_tank_merged.bin', offset: 0, size: 4, sha256: 'ab'.repeat(32), md5: MD5 },
  ...over,
});

test('the merged image comes from the manifest that slop build writes', () => {
  assert.deepEqual(mergedImage(manifest(), tank), { ok: true, image: { file: 'slop_tank_merged.bin', offset: 0, size: 4, md5: MD5, sha256: 'ab'.repeat(32) } });
  assert.equal(mergedImage(manifest({ merged: { ...manifest().merged, md5: MD5.toUpperCase() } }), tank).image.md5, MD5);
  const bad = [
    [null, /Not built yet/],
    [manifest({ node: 'cistern' }), /for cistern/],
    [manifest({ target: 'esp32s3' }), /targets esp32s3/],
    [manifest({ merged: undefined }), /no merged image/],
    [manifest({ merged: { ...manifest().merged, file: '../x.bin' } }), /file name/],
    [manifest({ merged: { ...manifest().merged, offset: -1 } }), /offset/],
    [manifest({ merged: { ...manifest().merged, size: 0 } }), /size/],
    [manifest({ merged: { ...manifest().merged, md5: 'nope' } }), /MD5/],
    [manifest({ merged: { ...manifest().merged, sha256: undefined } }), /SHA-256/],
  ];
  for (const [m, reason] of bad) {
    const r = mergedImage(m, tank);
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
  }
});

test('the bench is never flashed from the browser', () => {
  for (const b of [bench, { name: 'bench', target: 'esp32s3' }, null]) {
    const plan = flashPlan(b, manifest({ node: 'bench', target: 'esp32s3' }));
    assert.equal(plan.ok, false);
    assert.equal(plan.bench, true);
    assert.equal(plan.reason, BENCH_REFUSED);
  }
  assert.equal(flashPlan(tank, manifest()).ok, true);
  assert.match(flashPlan({ ...tank, target: 'esp32' }, manifest({ target: 'esp32' })).reason, /cannot flash the target esp32/);
});

test('the chip must match the target, and a node like the bench needs a person to confirm', () => {
  assert.equal(checkChip('esp32c3', 'ESP32-C3').ok, true);
  assert.equal(checkChip('esp32s3', 'ESP32-S3').ok, true);
  assert.equal(checkChip('esp32c3', 'ESP32-S3').ok, false);
  assert.equal(checkChip('esp32c3', undefined).ok, false);
  assert.equal(checkChip('esp32', 'ESP32').ok, false);
  assert.equal(looksLikeBench({ target: 'esp32s3' }, bench), true, 'the controller is an ESP32-S3 like the bench');
  assert.equal(looksLikeBench(tank, bench), false);
  assert.equal(looksLikeBench({ target: 'esp32s3' }, { target: 'esp32c6' }), true, 'every ESP32-S3 node is confirmed by MAC');
  assert.equal(looksLikeBench(tank, null), true, 'no bench target: nothing rules the bench out');
  assert.equal(looksLikeBench(tank, { target: null }), true);
});

test('the MD5 on the board must equal the build, and the browser must have Web Serial', () => {
  assert.equal(checkMd5(MD5, MD5).ok, true);
  assert.equal(checkMd5(MD5.toUpperCase(), MD5).ok, true);
  assert.equal(checkMd5('0'.repeat(32), MD5).ok, false);
  assert.equal(checkMd5('', '').ok, false, 'two empty hashes are no match');
  assert.equal(webSerialProblem({ serial: {} }), null);
  assert.equal(webSerialProblem({}), NO_WEB_SERIAL);
  assert.equal(webSerialProblem(undefined), NO_WEB_SERIAL);
  assert.deepEqual([percent(0, 0), percent(1, 4), percent(9, 4)], [0, 25, 100]);
});

const TOML = `spec = "quint/sys.qnt"
invariant = "safe"

[[node]]
name = "tank"
id = 1
target = "esp32c3"
lang = "c"
project = "firmware/tank"

[[node]]
name = "cistern"
id = 2
target = "esp32c3"
lang = "c"
project = "firmware/cistern"

[bench]
id = 4
module = "plant"
target = "esp32s3"
project = "firmware/bench"
`;

function project(t, files) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slop-flash-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(dirname(join(base, rel)), { recursive: true });
    writeFileSync(join(base, rel), data);
  }
  const api = { ...createProjectApi({ projects: [{ id: '.', dir: base }] }), ...createFlashApi({ projects: [{ id: '.', dir: base }] }) };
  const get = (path, query = {}) => api[path](new URL(`http://x${path}?${new URLSearchParams(query)}`));
  return { base, get };
}

const is404 = (err) => err.status === 404;

test('the backend lists every board and serves only the image the manifest describes', async (t) => {
  const p = project(t, {
    'slop.toml': TOML,
    'out/tank/manifest.json': JSON.stringify(manifest()),
    'out/tank/slop_tank_merged.bin': Buffer.from([1, 2, 3, 4]),
    'out/bench/manifest.json': JSON.stringify(manifest({ node: 'bench', target: 'esp32s3' })),
    'out/bench/slop_tank_merged.bin': Buffer.from([1, 2, 3, 4]),
  });
  const { boards } = await p.get('/api/flash');
  assert.deepEqual(boards.map((b) => [b.node, b.ok]), [['tank', true], ['cistern', false], ['bench', false]]);
  assert.equal(boards[2].reason, BENCH_REFUSED);
  assert.deepEqual([...(await p.get('/api/flash/image', { node: 'tank' }))], [1, 2, 3, 4]);
  for (const node of ['bench', 'cistern', 'nope', '../tank', '']) await assert.rejects(p.get('/api/flash/image', { node }), is404, node);

  const stages = await p.get('/api/stages');
  assert.equal(stages.flash.status, 'ready');
  assert.match(stages.flash.note, /1 of 2/);

  // A file that is not the size the manifest gives is not served.
  writeFileSync(join(p.base, 'out/tank/slop_tank_merged.bin'), Buffer.from([1, 2, 3]));
  await assert.rejects(p.get('/api/flash/image', { node: 'tank' }), is404);
});

test('the downloaded image must have the SHA-256 of the manifest before it is written', async () => {
  const data = new Uint8Array([1, 2, 3, 4]);
  const sha = toHex(await crypto.subtle.digest('SHA-256', data));
  assert.equal(sha, '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a');
  assert.equal(checkSha256(sha, sha.toUpperCase()).ok, true);
  const bad = checkSha256(sha, 'ab'.repeat(32));
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /does not match the manifest.*slop build again/);
  assert.equal(checkSha256('', '').ok, false, 'two empty hashes are no match');
});
