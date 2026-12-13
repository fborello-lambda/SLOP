// The Report stage (#44): check a signed report against the board. The rules live here, with no DOM and no
// serial port, so node can test them. The page reads the board with esptool-js and hands the bytes to this file.
//
// What is checked, and the order of trust:
// 1. The Ed25519 signature of the report, over its canonical JSON, with the public key of the machine that
//    signed. The `key_id` in the report must name that key.
// 2. The board: its chip ID (base MAC) and the MD5 of the app slot that boots, over `firmware_size` bytes.
// 3. The verdict inside the report. A signed `fail` is red even when the board matches.
// A report is green only when every check passes. A check that cannot run is "unknown", never a pass.

/** Keys sorted at every depth, no whitespace. This is the output of `canonical_json` in cli/src/report.rs. */
export function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
    return out;
  }
  return value;
}

const HEX = /^[0-9a-f]*$/;
const SIGNATURE_HEX = /^[0-9a-f]{128}$/;
const PUBLIC_KEY_HEX = /^[0-9a-f]{64}$/;

export function fromHex(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (s.length % 2 !== 0 || !HEX.test(s)) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const toHex = (bytes) => [...new Uint8Array(bytes.buffer ?? bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** `slop report sign` names a key by the first 16 hex digits of the SHA-256 of the raw public key. */
export async function keyId(publicKeyHex, subtle = globalThis.crypto?.subtle) {
  const raw = fromHex(publicKeyHex);
  if (!raw || !PUBLIC_KEY_HEX.test(String(publicKeyHex).trim().toLowerCase()) || !subtle) return null;
  return toHex(await subtle.digest('SHA-256', raw)).slice(0, 16);
}

/** MAC in any common spelling -> aa:bb:cc:dd:ee:ff. Null when it is not a MAC. */
export function normalizeMac(raw) {
  const s = String(raw ?? '').trim();
  const hex = s.length === 12 ? s : s.length === 17 && /^[0-9a-fA-F]{2}([:-][0-9a-fA-F]{2}){5}$/.test(s) ? s.replace(/[:-]/g, '') : '';
  return /^[0-9a-fA-F]{12}$/.test(hex) ? hex.toLowerCase().match(/../g).join(':') : null;
}

/**
 * Splits the text of a report file into the signed payload and the signature.
 * Returns { ok, payload, signature } or { ok: false, reason }.
 */
export function parseReport(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'The report is not JSON.' };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, reason: 'The report is not a JSON object.' };
  const { signature, ...payload } = json;
  if (typeof signature !== 'string') return { ok: false, reason: 'The report has no signature.' };
  if (payload.version !== 1) return { ok: false, reason: `The report has version ${payload.version ?? 'none'}. This page reads version 1.` };
  return { ok: true, payload, signature: signature.trim().toLowerCase() };
}

/**
 * The signature check. `state` is 'ok', 'bad' or 'unknown'. 'unknown' means that this browser cannot verify
 * Ed25519 or that no public key is available: it is never a pass.
 */
export async function checkSignature({ payload, signature }, publicKeyHex, subtle = globalThis.crypto?.subtle) {
  const pub = String(publicKeyHex ?? '').trim().toLowerCase();
  if (!PUBLIC_KEY_HEX.test(pub)) return { state: 'unknown', reason: 'No public key to check the signature with. Run slop report sign once on this machine.' };
  if (!SIGNATURE_HEX.test(signature)) return { state: 'bad', reason: 'The signature is not 64 bytes of hex.' };
  const id = await keyId(pub, subtle);
  if (id && payload.key_id !== id) {
    return { state: 'bad', reason: `The report names key ${payload.key_id ?? 'none'}, but the public key on this machine is ${id}.` };
  }
  if (!subtle) return { state: 'unknown', reason: 'This browser has no Web Crypto, so it cannot check the signature.' };
  let key;
  try {
    key = await subtle.importKey('raw', fromHex(pub), { name: 'Ed25519' }, false, ['verify']);
  } catch {
    return { state: 'unknown', reason: 'This browser cannot verify Ed25519 signatures. Use a current Chrome or Edge.' };
  }
  const data = new TextEncoder().encode(canonicalJson(payload));
  const ok = await subtle.verify({ name: 'Ed25519' }, key, fromHex(signature), data);
  return ok
    ? { state: 'ok', reason: `The Ed25519 signature is valid (key ${id}).` }
    : { state: 'bad', reason: 'The signature does not match the report: it was changed, or signed by another key.' };
}

// ---------- the board ----------

export const PARTITION_TABLE_OFFSET = 0x8000;
export const PARTITION_TABLE_SIZE = 0xc00;
const APP = 0x00;
const DATA = 0x01;
const SUBTYPE_FACTORY = 0x00;
const SUBTYPE_OTA_FIRST = 0x10;
const SUBTYPE_OTA_LAST = 0x1f;
const SUBTYPE_DATA_OTA = 0x00;

/** Entries of the partition table that the bootloader reads: 32 bytes each, magic 0xAA 0x50. */
export function parsePartitionTable(bytes) {
  const partitions = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 32 <= bytes.length; at += 32) {
    if (bytes[at] !== 0xaa || bytes[at + 1] !== 0x50) {
      // 0xEB 0xEB is the MD5 entry that ends the table, and all 0xFF is empty flash.
      if ((bytes[at] === 0xeb && bytes[at + 1] === 0xeb) || (bytes[at] === 0xff && bytes[at + 1] === 0xff)) break;
      return { ok: false, reason: `The partition table has a bad entry at byte ${at}.` };
    }
    const raw = bytes.subarray(at + 12, at + 28);
    const end = raw.indexOf(0);
    partitions.push({
      type: bytes[at + 2],
      subtype: bytes[at + 3],
      offset: view.getUint32(at + 4, true),
      size: view.getUint32(at + 8, true),
      name: new TextDecoder().decode(end < 0 ? raw : raw.subarray(0, end)),
    });
  }
  return partitions.length ? { ok: true, partitions } : { ok: false, reason: 'The partition table is empty. Is this a SLOP board?' };
}

/** The otadata partition and the app slots of a parsed table. */
export function layout(partitions) {
  const otadata = partitions.find((p) => p.type === DATA && p.subtype === SUBTYPE_DATA_OTA) ?? null;
  const factory = partitions.find((p) => p.type === APP && p.subtype === SUBTYPE_FACTORY) ?? null;
  const ota = partitions.filter((p) => p.type === APP && p.subtype >= SUBTYPE_OTA_FIRST && p.subtype <= SUBTYPE_OTA_LAST).sort((a, b) => a.subtype - b.subtype);
  return { otadata, factory, ota };
}

/** CRC-32 as `esp_rom_crc32_le`: the zlib CRC-32, started from `previous`. */
export function crc32(bytes, previous = 0) {
  let crc = ~previous >>> 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

export const OTA_STATE = { NEW: 0, PENDING_VERIFY: 1, VALID: 2, INVALID: 3, ABORTED: 4, UNDEFINED: 0xffffffff };

/** One 32-byte entry of otadata: ota_seq, a 20 byte label, ota_state, crc of ota_seq. */
export function parseOtaEntry(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getUint32(0, true);
  const state = view.getUint32(24, true);
  const crc = view.getUint32(28, true);
  const crcOk = crc === crc32(bytes.subarray(0, 4), 0xffffffff);
  // The bootloader rejects an entry with this sequence, state or CRC (bootloader_common_ota_select_valid).
  // With rollback on, it first turns every PENDING_VERIFY into ABORTED, so that state is not bootable either.
  const rejected = seq === 0xffffffff || state === OTA_STATE.INVALID || state === OTA_STATE.ABORTED;
  const pending = state === OTA_STATE.PENDING_VERIFY;
  return { seq, state, crc, crcOk, pending, valid: !rejected && !pending && crcOk };
}

/**
 * The app slot that the bootloader starts, from the partition table and the two otadata entries.
 * Mirrors bootloader_utility.c: the entry with the higher sequence wins (the first on a tie), the slot is
 * (seq - 1) % number of OTA slots, and with no valid entry the factory app runs, or else ota_0.
 * Returns { ok, slot, notes } or { ok: false, reason }.
 */
export function bootSlot(partitions, entries) {
  const { factory, ota } = layout(partitions);
  const notes = [];
  const pending = entries.some((e) => e.pending);
  for (const [i, e] of entries.entries()) {
    if (e.pending) notes.push(`otadata ${i} is PENDING_VERIFY: the app has not marked itself valid, so the next boot rolls back to the other slot.`);
  }
  const live = entries.map((e, i) => ({ ...e, i })).filter((e) => e.valid);
  if (live.length === 0 || ota.length === 0) {
    const slot = factory ?? ota[0];
    if (!slot) return { ok: false, reason: 'The partition table has no app slot.' };
    return { ok: true, slot, pending, notes: [...notes, factory ? 'No valid otadata: the factory app runs.' : 'No valid otadata: ota_0 runs.'] };
  }
  const best = live.length === 2 ? (entries[0].seq >= entries[1].seq ? live[0] : live[1]) : live[0];
  const slot = ota[(best.seq - 1) % ota.length];
  notes.push(`otadata ${best.i} has sequence ${best.seq}, so ${slot.name} runs.`);
  return { ok: true, slot, pending, notes };
}

// ---------- the verdict ----------

/**
 * Every check of a report against a board, and the colour of the whole.
 * `board` is { chip, mac, slot, md5, notes } as the page read it. Any part may be missing: the check is then
 * "unknown". Green needs every check to pass. Red is any check that failed. Otherwise the report is unverified.
 */
export function judge({ report, signature, board, node }) {
  const checks = [];
  const add = (id, state, text) => checks.push({ id, state, text });
  add('signature', signature.state, signature.reason);

  if (node !== undefined && report.node !== node) {
    add('node', 'bad', `This is the report of node ${report.node ?? 'none'}, but ${node} was selected.`);
  }

  // `slop report verify` recomputes the verdict from the traces. So does this page.
  const traces = Array.isArray(report.traces) ? report.traces : [];
  const expected = traces.length > 0 && traces.every((t) => t?.result === 'pass') ? 'pass' : 'fail';
  const verdict = report.verdict;
  if (verdict !== expected) {
    add('verdict', 'bad', `The report says ${verdict ?? 'no verdict'}, but its traces give ${expected}.`);
  } else {
    add('verdict', verdict === 'pass' ? 'ok' : 'bad', verdict === 'pass' ? 'The report says pass: every trace passed.' : 'The report itself says fail.');
  }

  if (board?.chipProblem) add('target', 'bad', board.chipProblem);

  if (board?.mac === undefined) {
    add('chip', 'unknown', 'The board was not read.');
  } else {
    const want = normalizeMac(report.chip_id);
    const got = normalizeMac(board.mac);
    add('chip', want && got && want === got ? 'ok' : 'bad', want && got && want === got
      ? `Chip ID ${got} matches the report.`
      : `This board is ${got ?? board.mac}, the report is for ${want ?? report.chip_id}.`);
  }

  if (board?.slot === undefined) {
    add('slot', 'unknown', 'The slot that boots was not read.');
  } else if (!board.slot) {
    add('slot', 'bad', board.slotReason ?? 'No app slot found on the board.');
  } else if (board.slot.size < report.firmware_size) {
    add('slot', 'bad', `The slot ${board.slot.name} holds ${board.slot.size} bytes, the firmware is ${report.firmware_size}.`);
  } else {
    add('slot', 'ok', `${board.slot.name} at 0x${board.slot.offset.toString(16)} boots. ${(board.notes ?? []).join(' ')}`.trim());
  }

  if (board?.md5 === undefined) {
    add('md5', 'unknown', 'The firmware was not hashed.');
  } else {
    const got = String(board.md5).toLowerCase();
    const want = String(report.firmware_md5 ?? '').toLowerCase();
    add('md5', got === want && want ? 'ok' : 'bad', got === want && want
      ? `MD5 ${got} of the firmware on the board matches the report.`
      : `MD5 ${got} on the board differs from the report ${want || 'none'}. This is not the tested firmware.`);
  }

  if (board?.pending) {
    // The bootloader aborts a PENDING_VERIFY app at the next boot and starts the other slot. The page
    // predicts that slot, and its own reset is what rolls back. So the board is not at rest: no green.
    add('validated', 'unknown', 'The running app has not marked itself valid yet, so the next boot rolls back to the other slot. Let the new app run until it is valid, then check again.');
  }

  const color = checks.some((c) => c.state === 'bad') ? 'red' : checks.every((c) => c.state === 'ok') ? 'green' : 'unverified';
  return { color, checks };
}

export const COLOR_TEXT = {
  green: 'GREEN. This board runs the firmware that the signed report tested.',
  red: 'RED. This board does not match the signed report.',
  unverified: 'UNVERIFIED. Something could not be checked. This is not a pass.',
};
