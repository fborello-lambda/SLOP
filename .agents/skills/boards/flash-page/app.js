// SLOP flash test page. Plain ES module, no build step.
// esptool-js is pinned to exactly 0.7.1. API checked against the 0.7.1
// typings (lib/esploader.d.ts, lib/webserial.d.ts, lib/types/*.d.ts):
//   new Transport(port), new ESPLoader({ transport, baudrate, romBaudrate, terminal })
//   loader.main() -> chip description string, loader.chip.CHIP_NAME,
//   loader.chip.readMac(loader), loader.detectFlashSize(),
//   loader.writeFlash({ fileArray: [{ data: Uint8Array, address }], ... })
//     (0.7.1 requires Uint8Array data; older versions took binary strings),
//   loader.readFlash(addr, size, onPacket) -> Uint8Array,
//   loader.flashMd5sum(addr, size) -> hex string,
//   loader.after("hard_reset").
import { ESPLoader, Transport } from "https://cdn.jsdelivr.net/npm/esptool-js@0.7.1/bundle.js";

// ---------- pure helpers (no DOM, no serial) ----------

// Small MD5 over a Uint8Array. SubtleCrypto has no MD5.
export function md5(bytes) {
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const len = bytes.length;
  const padLen = ((len + 8) >>> 6 << 6) + 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, (len * 8) >>> 0, true);
  dv.setUint32(padLen - 4, Math.floor(len / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < padLen; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = S[(i >>> 4) * 4 + (i & 3)];
      const t = (a + f + K[i] + M[g]) >>> 0;
      a = d; d = c; c = b;
      b = (b + ((t << s) | (t >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((w, i) => out.setUint32(i * 4, w, true));
  return [...new Uint8Array(out.buffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// CRC-32 (IEEE, reflected) with zlib semantics: crc32(buf, init).
// ESP-IDF computes the otadata CRC as esp_rom_crc32_le(UINT32_MAX, &ota_seq, 4).
// The ROM function inverts the seed on entry and the result on exit, like zlib,
// so the expected value is crc32(seqBytes, 0xFFFFFFFF).
let CRC_TABLE;
export function crc32(bytes, init = 0) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = ~init >>> 0;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

// Partition table: 32-byte entries at 0x8000.
// magic u16 0x50AA, type u8, subtype u8, offset u32, size u32, label[16], flags u32.
// An entry with magic 0xEBEB is the MD5 entry; 0xFFFF ends the table.
export function parsePartitions(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [];
  for (let off = 0; off + 32 <= bytes.length; off += 32) {
    const magic = dv.getUint16(off, true);
    if (magic !== 0x50aa) break;
    const label = new TextDecoder().decode(bytes.subarray(off + 12, off + 28)).replace(/\0.*$/s, "");
    parts.push({
      type: bytes[off + 2],
      subtype: bytes[off + 3],
      offset: dv.getUint32(off + 4, true),
      size: dv.getUint32(off + 8, true),
      label,
      flags: dv.getUint32(off + 28, true),
    });
  }
  return parts;
}

// One otadata sector: ota_seq u32, seq_label[20], ota_state u32, crc u32 (32 bytes).
// ota_state: 0 NEW, 1 PENDING_VERIFY, 2 VALID, 3 INVALID, 4 ABORTED, 0xFFFFFFFF UNDEFINED.
export function parseOtaSelect(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, 32);
  const seq = dv.getUint32(0, true);
  const state = dv.getUint32(24, true);
  const crc = dv.getUint32(28, true);
  const crcOk = crc === crc32(bytes.subarray(0, 4), 0xffffffff);
  const valid = seq !== 0xffffffff && seq !== 0 && crcOk && state !== 3 && state !== 4;
  return { seq, state, crc, crcOk, valid };
}

// Decide which app partition the bootloader picks.
// Highest valid ota_seq wins; slot = (seq - 1) % number of OTA app slots.
// No valid otadata: factory if present, else ota_0.
// Not modelled: app rollback (a PENDING_VERIFY image that fails to confirm).
export function pickBootSlot(parts, otaSel) {
  const apps = parts.filter((p) => p.type === 0x00);
  const otaApps = apps.filter((p) => p.subtype >= 0x10 && p.subtype <= 0x1f).sort((x, y) => x.subtype - y.subtype);
  const factory = apps.find((p) => p.subtype === 0x00);
  const valid = (otaSel || []).filter((s) => s.valid);
  if (otaApps.length && valid.length) {
    const seq = Math.max(...valid.map((s) => s.seq));
    const idx = (seq - 1) % otaApps.length;
    return { part: otaApps[idx], reason: `ota_seq ${seq} -> ota_${idx}` };
  }
  if (factory) return { part: factory, reason: "no valid otadata -> factory" };
  if (otaApps.length) return { part: otaApps[0], reason: "no valid otadata, no factory -> ota_0" };
  return { part: null, reason: "no app partition found" };
}

export const hex = (n) => "0x" + n.toString(16);
// Text read from a board (labels, chip description) goes into innerHTML, so escape it.
export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// A flash offset must be written out in full and sector aligned. Number("") is 0,
// so an empty field would otherwise write over the bootloader at 0x0.
export function parseOffset(s) {
  const t = String(s).trim();
  if (!/^(0x[0-9a-f]+|[0-9]+)$/i.test(t)) return NaN;
  const v = Number(t);
  return Number.isSafeInteger(v) && v % 0x1000 === 0 ? v : NaN;
}

// ---------- browser UI ----------

if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const logEl = $("log");
  const log = (s) => { logEl.textContent += s + "\n"; logEl.scrollTop = logEl.scrollHeight; };
  const terminal = {
    clean: () => { logEl.textContent = ""; },
    writeLine: (s) => log(s),
    write: (s) => { logEl.textContent += s; logEl.scrollTop = logEl.scrollHeight; },
  };

  let transport = null;
  let loader = null;

  const setConnected = (on) => {
    $("connect").disabled = on;
    $("disconnect").disabled = !on;
    $("flash").disabled = !on;
    $("verify").disabled = !on;
  };

  const readFile = (file) => file.arrayBuffer().then((b) => new Uint8Array(b));
  const parseNum = (s) => { const v = Number(String(s).trim()); return Number.isFinite(v) ? v : NaN; };

  function addImageRow(offset = "0x0") {
    const row = document.createElement("div");
    row.innerHTML = `<label>Offset <input type="text" class="off" value="${offset}"></label>
      <label>File <input type="file" class="bin" accept=".bin"></label>
      <button class="rm">Remove</button>`;
    row.querySelector(".rm").onclick = () => row.remove();
    $("images").appendChild(row);
  }
  addImageRow("0x0");
  $("addimg").onclick = () => addImageRow("0x20000");
  $("clearlog").onclick = () => terminal.clean();

  $("connect").onclick = async () => {
    if (!("serial" in navigator)) { log("Web Serial is not available. Use Chrome or Edge."); return; }
    try {
      const port = await navigator.serial.requestPort();
      transport = new Transport(port, false);
      loader = new ESPLoader({
        transport,
        baudrate: Number($("baud").value),
        romBaudrate: 115200,
        terminal,
        debugLogging: false,
      });
      const desc = await loader.main(); // detect chip, load stub, switch baud
      const mac = await loader.chip.readMac(loader);
      const flashSize = await loader.detectFlashSize();
      $("chipinfo").innerHTML = `<table>
        <tr><th>Chip</th><td>${esc(loader.chip.CHIP_NAME)}</td></tr>
        <tr><th>Description</th><td>${esc(desc)}</td></tr>
        <tr><th>Base MAC</th><td>${esc(mac)}</td></tr>
        <tr><th>Flash size</th><td>${flashSize ?? "unknown"}</td></tr></table>`;
      setConnected(true);
    } catch (e) {
      log("Connect failed: " + (e && e.message ? e.message : e));
      await safeDisconnect();
    }
  };

  async function safeDisconnect() {
    try { if (transport) await transport.disconnect(); } catch (e) { log("Disconnect: " + e.message); }
    transport = null; loader = null;
    setConnected(false);
  }
  $("disconnect").onclick = safeDisconnect;

  $("flash").onclick = async () => {
    const rows = [...$("images").children];
    const fileArray = [];
    for (const r of rows) {
      const f = r.querySelector(".bin").files[0];
      const address = parseOffset(r.querySelector(".off").value);
      if (!f) continue;
      if (Number.isNaN(address)) { log("Bad offset: \"" + r.querySelector(".off").value + "\". Use a sector-aligned value such as 0x0 or 0x20000."); return; }
      fileArray.push({ data: await readFile(f), address, name: f.name });
    }
    if (!fileArray.length) { log("Choose at least one .bin file."); return; }
    const total = fileArray.reduce((n, x) => n + x.data.length, 0);
    const sizes = fileArray.map((x) => x.data.length);
    const t0 = performance.now();
    const timer = setInterval(() => { $("elapsed").textContent = ((performance.now() - t0) / 1000).toFixed(1) + " s"; }, 200);
    $("flash").disabled = true;
    try {
      fileArray.forEach((x) => log(`Write ${x.name} (${x.data.length} B) at ${hex(x.address)}`));
      await loader.writeFlash({
        fileArray: fileArray.map(({ data, address }) => ({ data, address })),
        flashMode: "keep",
        flashFreq: "keep",
        flashSize: "keep",
        eraseAll: $("eraseall").checked,
        compress: true,
        reportProgress: (fileIndex, written, fileTotal) => {
          const before = sizes.slice(0, fileIndex).reduce((n, s) => n + s, 0);
          // written/fileTotal count compressed bytes; scale to the file size.
          const done = before + (fileTotal ? (written / fileTotal) * sizes[fileIndex] : 0);
          $("progress").value = Math.round((done / total) * 100);
        },
        calculateMD5Hash: (image) => md5(image),
      });
      $("progress").value = 100;
      log(`Flash done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Hard reset.`);
      await loader.after("hard_reset");
    } catch (e) {
      log("Flash failed: " + (e && e.message ? e.message : e));
    } finally {
      clearInterval(timer);
      $("elapsed").textContent = ((performance.now() - t0) / 1000).toFixed(1) + " s";
      // After a hard reset the board runs its app, not the stub. Reconnect to verify.
      await safeDisconnect();
    }
  };

  let verifying = false;
  $("verify").onclick = async () => {
    if (verifying) return; // one command stream per serial link
    verifying = true;
    $("verify").disabled = true;
    $("verdict").textContent = "";
    try {
      let size = NaN;
      let expected = $("appmd5").value.trim().toLowerCase();
      const f = $("appbin").files[0];
      if (f) {
        const bin = await readFile(f);
        size = bin.length;
        const local = md5(bin);
        log(`Local ${f.name}: ${size} B, MD5 ${local}`);
        if (expected && expected !== local) log("Note: typed MD5 differs from the file MD5. Using the file MD5.");
        expected = local;
      } else {
        size = parseNum($("appsize").value);
        if (Number.isSafeInteger(size)) log("Note: MATCH with a typed size covers only the first " + size + " bytes of the slot. Use the exact firmware_size.");
      }
      if (!Number.isFinite(size) || size <= 0) { log("Choose the app .bin or type its size."); return; }
      if (!/^[0-9a-f]{32}$/.test(expected)) { log("Need an expected MD5 (choose the .bin or type 32 hex chars)."); return; }

      log("Read partition table at 0x8000 ...");
      const pt = await loader.readFlash(0x8000, 0xc00);
      const parts = parsePartitions(pt);
      if (!parts.length) { log("No partition table at 0x8000."); return; }
      $("parts").innerHTML = "<table><tr><th>label</th><th>type</th><th>subtype</th><th>offset</th><th>size</th></tr>" +
        parts.map((p) => `<tr><td>${esc(p.label)}</td><td>${hex(p.type)}</td><td>${hex(p.subtype)}</td><td>${hex(p.offset)}</td><td>${hex(p.size)}</td></tr>`).join("") +
        "</table>";

      const otadata = parts.find((p) => p.type === 0x01 && p.subtype === 0x00);
      let sel = [];
      if (otadata) {
        log(`Read otadata at ${hex(otadata.offset)} ...`);
        const od = await loader.readFlash(otadata.offset, 0x2000);
        sel = [parseOtaSelect(od.subarray(0, 32)), parseOtaSelect(od.subarray(0x1000, 0x1020))];
        sel.forEach((s, i) => log(`otadata[${i}]: seq=${hex(s.seq)} state=${hex(s.state)} crc ${s.crcOk ? "ok" : "bad"} -> ${s.valid ? "valid" : "ignored"}`));
      } else {
        log("No otadata partition.");
      }
      const { part, reason } = pickBootSlot(parts, sel);
      log("Boot slot: " + reason);
      if (!part) return;
      if (size > part.size) { log(`Size ${size} is larger than ${part.label} (${part.size}).`); return; }

      log(`flashMd5sum(${hex(part.offset)}, ${size}) ...`);
      const got = (await loader.flashMd5sum(part.offset, size)).toLowerCase();
      const ok = got === expected;
      log(`Flash MD5 ${got}, expected ${expected}: ${ok ? "MATCH" : "MISMATCH"}`);
      $("verdict").innerHTML = `<span class="${ok ? "ok" : "bad"}">${ok ? "MATCH" : "MISMATCH"}</span> ` +
        `slot ${part.label} @ ${hex(part.offset)}, ${size} B`;
    } catch (e) {
      log("Verify failed: " + (e && e.message ? e.message : e));
    } finally {
      verifying = false;
      $("verify").disabled = !loader;
    }
  };

  navigator.serial?.addEventListener("disconnect", (e) => {
    if (!transport || e.target !== transport.device) return; // another board was unplugged
    log("Port disconnected."); safeDisconnect();
  });
}
