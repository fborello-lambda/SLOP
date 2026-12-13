// The decisions of the Flash stage: which board may be flashed from the browser, which image, and
// whether the board and the MD5 match. The backend uses the same rules to serve the image, so the page
// and the server agree on what is flashed. Pure: no DOM, no serial port.

// slop.toml target -> the CHIP_NAME that esptool-js reports.
export const CHIPS = { esp32s3: 'ESP32-S3', esp32c3: 'ESP32-C3' };

export const BENCH_REFUSED = 'The bench is never flashed from the browser: the backend holds its port. Flash it with idf.py.';
export const NO_WEB_SERIAL = 'Flashing needs Web Serial. Open this page in Chrome or Edge on a computer.';

const IMAGE_FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.bin$/;
const MD5 = /^[0-9a-f]{32}$/;

export const isBench = (node) => !node || node.kind === 'bench' || node.name === 'bench';

/**
 * The merged image of a `slop build` manifest for this node: { file, offset, size, md5 }, or a reason.
 * `slop build` writes it as the top-level `merged` entry of out/<node>/manifest.json.
 */
export function mergedImage(manifest, node) {
  if (!manifest || typeof manifest !== 'object') return { ok: false, reason: `Not built yet. Run slop build ${node.name}.` };
  if (manifest.node !== node.name) return { ok: false, reason: `The manifest is for ${manifest.node ?? 'no node'}, not ${node.name}.` };
  if (manifest.target !== node.target) return { ok: false, reason: `The image targets ${manifest.target ?? 'no chip'}, but slop.toml says ${node.target}. Run slop build ${node.name} again.` };
  const m = manifest.merged;
  if (!m || typeof m !== 'object') return { ok: false, reason: 'The manifest names no merged image. Run slop build again.' };
  if (typeof m.file !== 'string' || !IMAGE_FILE.test(m.file)) return { ok: false, reason: 'The merged image has no valid file name.' };
  if (!Number.isSafeInteger(m.offset) || m.offset < 0) return { ok: false, reason: 'The merged image has no valid offset.' };
  if (!Number.isSafeInteger(m.size) || m.size <= 0) return { ok: false, reason: 'The merged image has no valid size.' };
  const md5 = typeof m.md5 === 'string' ? m.md5.toLowerCase() : '';
  if (!MD5.test(md5)) return { ok: false, reason: 'The merged image has no valid MD5.' };
  return { ok: true, image: { file: m.file, offset: m.offset, size: m.size, md5 } };
}

/** What the page offers for one board of slop.toml: { node, target, ok, image?, reason? }. */
export function flashPlan(node, manifest) {
  const base = { node: node?.name ?? 'bench', target: node?.target ?? null, bench: isBench(node) };
  if (base.bench) return { ...base, ok: false, reason: BENCH_REFUSED };
  if (!CHIPS[node.target]) return { ...base, ok: false, reason: `This page cannot flash the target ${node.target ?? 'none'}.` };
  const img = mergedImage(manifest, node);
  return img.ok ? { ...base, ok: true, image: img.image, idf_version: manifest.idf_version ?? null } : { ...base, ok: false, reason: img.reason };
}

/** The chip that esptool-js found against the target of the node. */
export function checkChip(target, chipName) {
  const want = CHIPS[target];
  if (!want) return { ok: false, reason: `Unknown target ${target}.` };
  if (typeof chipName !== 'string' || !chipName.startsWith(want)) return { ok: false, reason: `This board is ${chipName || 'unknown'}, but the image needs ${want}. Pick the port of another board.` };
  return { ok: true, reason: `${chipName} matches the target ${target}.` };
}

/**
 * The bench is an ESP32-S3 like the controller, so the chip alone cannot tell them apart. For a node
 * whose chip matches the bench's, the person confirms with the MAC of the board on screen.
 */
export const looksLikeBench = (node, bench) => Boolean(bench?.target) && bench.target === node?.target;

/** The MD5 that the flasher stub computed on the board against the build. */
export function checkMd5(onBoard, expected) {
  const a = String(onBoard ?? '').toLowerCase();
  const b = String(expected ?? '').toLowerCase();
  return MD5.test(a) && a === b
    ? { ok: true, reason: `MD5 ${a} on the board matches the build.` }
    : { ok: false, reason: `MD5 ${a || 'unknown'} on the board differs from the build ${b}.` };
}

/** Null when this browser can flash, or the reason why not. */
export const webSerialProblem = (nav) => (nav && 'serial' in nav ? null : NO_WEB_SERIAL);

export const percent = (written, total) => (total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 0);
