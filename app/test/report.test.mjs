// The Report stage (#44): the signature of a report, the board that it is checked against, and the colour.
// The fixture report was signed by `slop report sign` (Rust), so the canonical JSON and the Ed25519
// check here are tested against the real signer, not against this file's own idea of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLOR_TEXT, bootSlot, canonicalJson, checkSignature, crc32, judge, keyId, layout, normalizeMac,
  parseOtaEntry, parsePartitionTable, parseReport,
} from '../public/lib/report.mjs';
import { createReportApi, keyDir, publicKey } from '../server/report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const REPORT = readFileSync(join(here, 'fixtures/report/report.json'), 'utf8');
const PUB = readFileSync(join(here, 'fixtures/report/signing.pub'), 'utf8').trim();

test('canonical JSON sorts keys at every depth and has no whitespace', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 'x' } }), '{"a":{"c":"x","d":[{"y":2,"z":1}]},"b":1}');
  // The fixture is stored in canonical form by Rust: the page must give the same bytes back.
  const { signature, ...payload } = JSON.parse(REPORT);
  assert.ok(signature);
  assert.equal(canonicalJson(JSON.parse(REPORT)), REPORT.trim());
  assert.equal(`${canonicalJson(payload).slice(0, -1)},"signature":"${signature}"}`.length, REPORT.trim().length);
});

test('a report signed by slop report sign verifies, and any change breaks it', async () => {
  const parsed = parseReport(REPORT);
  assert.equal(parsed.ok, true);
  assert.equal(await keyId(PUB), parsed.payload.key_id);
  const ok = await checkSignature(parsed, PUB);
  assert.equal(ok.state, 'ok', ok.reason);

  const tampered = (field, value) => parseReport(JSON.stringify({ ...JSON.parse(REPORT), [field]: value }));
  for (const [field, value] of [['firmware_md5', '0'.repeat(32)], ['verdict', 'fail'], ['chip_id', 'aa:bb:cc:dd:ee:02'], ['injected', 1]]) {
    const r = await checkSignature(tampered(field, value), PUB);
    assert.equal(r.state, 'bad', field);
  }
  // Another key: the key_id in the report does not name it.
  const other = '11'.repeat(32);
  const wrong = await checkSignature(parsed, other);
  assert.equal(wrong.state, 'bad');
  assert.match(wrong.reason, /names key/);
  // A flipped bit in the signature.
  const flipped = { ...parsed, signature: `${parsed.signature.slice(0, -1)}${parsed.signature.endsWith('0') ? '1' : '0'}` };
  assert.equal((await checkSignature(flipped, PUB)).state, 'bad');
});

test('a signature that cannot be checked is unknown, never a pass', async () => {
  const parsed = parseReport(REPORT);
  assert.equal((await checkSignature(parsed, null)).state, 'unknown');
  assert.equal((await checkSignature(parsed, 'not a key')).state, 'unknown');
  assert.equal((await checkSignature({ ...parsed, signature: 'abcd' }, PUB)).state, 'bad');
  // A browser with no Ed25519: importKey throws.
  const old = { digest: crypto.subtle.digest.bind(crypto.subtle), importKey: async () => { throw new Error('unsupported'); } };
  const r = await checkSignature(parsed, PUB, old);
  assert.equal(r.state, 'unknown');
  assert.match(r.reason, /Ed25519/);
  // No Web Crypto at all.
  assert.equal((await checkSignature(parsed, PUB, null)).state, 'unknown');
});

test('a report that is not a version 1 object with a signature is refused', () => {
  assert.equal(parseReport('nope').ok, false);
  assert.equal(parseReport('[]').ok, false);
  assert.match(parseReport('{"version":1}').reason, /no signature/);
  assert.match(parseReport('{"version":2,"signature":"aa"}').reason, /version 2/);
});

test('MACs compare in any spelling', () => {
  assert.equal(normalizeMac('AA:BB:CC:DD:EE:01'), 'aa:bb:cc:dd:ee:01');
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-01'), 'aa:bb:cc:dd:ee:01');
  assert.equal(normalizeMac('aabbccddee01'), 'aa:bb:cc:dd:ee:01');
  assert.equal(normalizeMac('aa:bb:cc'), null);
  assert.equal(normalizeMac(undefined), null);
});

// ---------- the board ----------

// Partitions of firmware/tank/partitions.csv. The table is the binary format of gen_esp32part.py.
const TABLE = [
  ['nvs', 1, 2, 0x9000, 0x6000],
  ['otadata', 1, 0, 0xf000, 0x2000],
  ['phy_init', 1, 1, 0x11000, 0x1000],
  ['ota_0', 0, 0x10, 0x20000, 0x1e0000],
  ['ota_1', 0, 0x11, 0x200000, 0x1e0000],
];
function table(rows = TABLE, tail = 'empty') {
  const out = new Uint8Array(0xc00).fill(0xff);
  const view = new DataView(out.buffer);
  rows.forEach(([name, type, subtype, offset, size], i) => {
    const at = i * 32;
    out.set([0xaa, 0x50, type, subtype], at);
    view.setUint32(at + 4, offset, true);
    view.setUint32(at + 8, size, true);
    out.fill(0, at + 12, at + 28);
    out.set(new TextEncoder().encode(name), at + 12);
    view.setUint32(at + 28, 0, true);
  });
  if (tail === 'md5') out.set([0xeb, 0xeb], rows.length * 32);
  return out;
}
function otaEntry(seq, state = 2, crc = crc32(new Uint8Array(new Uint32Array([seq]).buffer), 0xffffffff)) {
  const out = new Uint8Array(32).fill(0xff);
  const view = new DataView(out.buffer);
  view.setUint32(0, seq, true);
  view.setUint32(24, state, true);
  view.setUint32(28, crc, true);
  return parseOtaEntry(out);
}
const parts = () => parsePartitionTable(table()).partitions;

test('the CRC-32 of otadata is esp_rom_crc32_le over the sequence', () => {
  const seq = (n) => new Uint8Array(new Uint32Array([n]).buffer);
  // Values from Python: zlib.crc32(struct.pack('<I', n), 0xFFFFFFFF).
  assert.equal(crc32(seq(1), 0xffffffff), 0x4743989a);
  assert.equal(crc32(seq(2), 0xffffffff), 0x55f63774);
  assert.equal(crc32(seq(3), 0xffffffff), 0xed4a5011);
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('the partition table is read as the bootloader reads it', () => {
  const t = parsePartitionTable(table());
  assert.equal(t.ok, true);
  assert.deepEqual(t.partitions.map((p) => p.name), ['nvs', 'otadata', 'phy_init', 'ota_0', 'ota_1']);
  assert.deepEqual(t.partitions[4], { name: 'ota_1', type: 0, subtype: 0x11, offset: 0x200000, size: 0x1e0000 });
  assert.deepEqual(parsePartitionTable(table(TABLE, 'md5')).partitions.length, 5);
  const l = layout(t.partitions);
  assert.equal(l.otadata.offset, 0xf000);
  assert.deepEqual(l.ota.map((p) => p.name), ['ota_0', 'ota_1']);
  assert.equal(l.factory, null);
  assert.equal(parsePartitionTable(new Uint8Array(0xc00).fill(0xff)).ok, false);
  const bad = table();
  bad[0] = 0x12;
  assert.match(parsePartitionTable(bad).reason, /bad entry/);
});

test('the slot that boots follows the otadata sequence, as bootloader_utility.c does', () => {
  const slot = (a, b) => bootSlot(parts(), [a, b]).slot?.name;
  assert.equal(slot(otaEntry(1), otaEntry(0xffffffff, 0xffffffff, 0xffffffff)), 'ota_0');
  assert.equal(slot(otaEntry(1), otaEntry(2)), 'ota_1');
  assert.equal(slot(otaEntry(3), otaEntry(2)), 'ota_0', 'seq 3 wraps to the first of two slots');
  assert.equal(slot(otaEntry(2), otaEntry(3)), 'ota_0');
  assert.equal(slot(otaEntry(4), otaEntry(3)), 'ota_1');
  // The higher sequence wins only among valid entries.
  assert.equal(slot(otaEntry(1), otaEntry(2, 3)), 'ota_0', 'INVALID is skipped');
  assert.equal(slot(otaEntry(1), otaEntry(2, 4)), 'ota_0', 'ABORTED is skipped');
  assert.equal(slot(otaEntry(1), otaEntry(2, 2, 0xdeadbeef)), 'ota_0', 'a bad CRC is skipped');
  // Nothing valid: no factory in this table, so ota_0.
  const none = bootSlot(parts(), [otaEntry(0xffffffff, 0xffffffff, 0xffffffff), otaEntry(0xffffffff, 0xffffffff, 0xffffffff)]);
  assert.equal(none.slot.name, 'ota_0');
  assert.match(none.notes.join(' '), /ota_0 runs/);
  // With a factory app, an empty otadata runs the factory.
  const withFactory = parsePartitionTable(table([...TABLE, ['factory', 0, 0, 0x300000, 0x100000]])).partitions;
  assert.equal(bootSlot(withFactory, [otaEntry(0xffffffff, 0xffffffff, 0xffffffff), otaEntry(0xffffffff, 0xffffffff, 0xffffffff)]).slot.name, 'factory');
  assert.equal(bootSlot([], [otaEntry(1), otaEntry(1)]).ok, false);
});

test('an app that has not validated itself is reported, and the next boot rolls back', () => {
  const r = bootSlot(parts(), [otaEntry(1, 2), otaEntry(2, 1)]);
  assert.equal(r.slot.name, 'ota_0', 'a PENDING_VERIFY entry is aborted by the next boot');
  assert.match(r.notes.join(' '), /PENDING_VERIFY/);
  assert.match(r.notes.join(' '), /rolls back/);
});

// ---------- the colour ----------

const report = JSON.parse(REPORT);
const slotOk = { name: 'ota_0', offset: 0x20000, size: 0x1e0000 };
const board = (over = {}) => ({ chip: 'ESP32-C3', mac: 'AA:BB:CC:DD:EE:01', slot: slotOk, md5: report.firmware_md5, notes: [], ...over });
const sigOk = { state: 'ok', reason: 'signature ok' };
const stateOf = (r, id) => r.checks.find((c) => c.id === id)?.state;

test('a board with a matching report is green', () => {
  const r = judge({ report, signature: sigOk, board: board() });
  assert.equal(r.color, 'green');
  assert.deepEqual(r.checks.map((c) => c.state), ['ok', 'ok', 'ok', 'ok', 'ok']);
  assert.match(COLOR_TEXT[r.color], /^GREEN/);
});

test('the same board after an untested update is red', () => {
  // slop ota put another image in the other slot. The page reads the slot that boots: the MD5 differs.
  const r = judge({ report, signature: sigOk, board: board({ slot: { ...slotOk, name: 'ota_1', offset: 0x200000 }, md5: 'f'.repeat(32) }) });
  assert.equal(r.color, 'red');
  assert.equal(stateOf(r, 'md5'), 'bad');
  assert.match(r.checks.find((c) => c.id === 'md5').text, /not the tested firmware/);
  assert.equal(stateOf(r, 'chip'), 'ok', 'it is still the same board');
});

test('every failed check turns the report red', () => {
  const cases = {
    'another board': [board({ mac: '11:22:33:44:55:66' }), 'chip'],
    'another chip family': [board({ chipProblem: 'This board is ESP32-S3, but the image needs ESP32-C3.' }), 'target'],
    'no slot': [board({ slot: null, slotReason: 'The partition table is empty.', md5: undefined }), 'slot'],
    'a slot that is too small': [board({ slot: { ...slotOk, size: 100 } }), 'slot'],
  };
  for (const [what, [b, id]] of Object.entries(cases)) {
    const r = judge({ report, signature: sigOk, board: b });
    assert.equal(r.color, 'red', what);
    assert.equal(stateOf(r, id), 'bad', what);
  }
  assert.equal(judge({ report, signature: { state: 'bad', reason: 'x' }, board: board() }).color, 'red');
  // A signed fail is red even when the board matches.
  const failed = judge({ report: { ...report, verdict: 'fail' }, signature: sigOk, board: board() });
  assert.equal(failed.color, 'red');
  assert.equal(stateOf(failed, 'verdict'), 'bad');
});

test('anything that was not checked leaves the report unverified, not green', () => {
  assert.equal(judge({ report, signature: sigOk, board: null }).color, 'unverified', 'signature only');
  assert.equal(judge({ report, signature: { state: 'unknown', reason: 'no Ed25519' }, board: board() }).color, 'unverified');
  assert.equal(judge({ report, signature: sigOk, board: board({ md5: undefined }) }).color, 'unverified');
  // A failure still wins over a check that did not run.
  assert.equal(judge({ report, signature: sigOk, board: board({ md5: '0'.repeat(32), mac: undefined }) }).color, 'red');
});

// ---------- the backend ----------

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'slop-report-'));
  writeFileSync(join(dir, 'slop.toml'), 'spec = "s.qnt"\ninvariant = "safe"\n[[node]]\nname = "heater"\nid = 1\ntarget = "esp32c3"\nlang = "c"\nproject = "firmware/heater"\n[[node]]\nname = "tank"\nid = 2\ntarget = "esp32c3"\nlang = "c"\nproject = "firmware/tank"\n');
  mkdirSync(join(dir, 'out/heater'), { recursive: true });
  writeFileSync(join(dir, 'out/heater/report.json'), REPORT);
  return dir;
}
const url = (path, q = {}) => new URL(`http://x${path}?${new URLSearchParams(q)}`);

test('the key folder is found in the order that slop report sign uses', () => {
  assert.equal(keyDir({ SLOP_KEY_DIR: '/k', XDG_CONFIG_HOME: '/x', HOME: '/h' }), '/k');
  assert.equal(keyDir({ XDG_CONFIG_HOME: '/x', HOME: '/h' }), join('/x', 'slop'));
  assert.equal(keyDir({ HOME: '/h' }), join('/h', '.config', 'slop'));
});

test('the backend serves the report of a node and the public key, and refuses other names', async () => {
  const dir = project();
  const keys = mkdtempSync(join(tmpdir(), 'slop-keys-'));
  try {
    writeFileSync(join(keys, 'signing.pub'), `${PUB}\n`);
    const api = createReportApi({ projects: [{ id: 'p', dir }], env: { SLOP_KEY_DIR: keys } });
    const list = await api['/api/report'](url('/api/report'));
    assert.deepEqual(list.nodes, [{ node: 'heater', target: 'esp32c3', report: true }, { node: 'tank', target: 'esp32c3', report: false }]);
    const one = await api['/api/report/node'](url('/api/report/node', { node: 'heater' }));
    assert.equal(one.report, REPORT);
    assert.equal(one.publicKey, PUB);
    assert.equal((await api['/api/report/node'](url('/api/report/node', { node: 'tank' }))).report, null);
    for (const node of ['../etc', 'bench', 'nope', '']) {
      await assert.rejects(api['/api/report/node'](url('/api/report/node', { node })), { status: 404 }, node);
    }
    await assert.rejects(api['/api/report'](url('/api/report', { project: 'other' })), { status: 404 });
    // The page cannot trust a key that is not 32 bytes of hex.
    writeFileSync(join(keys, 'signing.pub'), 'nothex\n');
    assert.equal(await publicKey({ SLOP_KEY_DIR: keys }), null);
    assert.equal(await publicKey({ SLOP_KEY_DIR: join(keys, 'missing') }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
  }
});

test('a symlinked out/ folder cannot show another file as a report', async () => {
  const dir = project();
  const other = mkdtempSync(join(tmpdir(), 'slop-other-'));
  try {
    writeFileSync(join(other, 'report.json'), '{"secret":true}');
    rmSync(join(dir, 'out/heater'), { recursive: true });
    symlinkSync(other, join(dir, 'out/heater'));
    const api = createReportApi({ projects: [{ id: 'p', dir }], env: {} });
    assert.equal((await api['/api/report/node'](url('/api/report/node', { node: 'heater' }))).report, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
