// Reads and writes the files that the chat agent proposes and the user accepts: slop.toml and
// quint/<system>/<file>.qnt of one project. Only a message of the user's browser writes, never output
// of the agent. A generated file is never in that set (AGENTS.md hard rule 1): logic, plant model,
// diagrams and traces all live in other places.
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { ALLOWED_PATHS, allowedPath } from '../public/lib/proposals.mjs';

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_FILES = 20;

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function checkPath(p) {
  if (allowedPath(p)) return p;
  throw bad(`path not allowed: ${JSON.stringify(p)}. Only ${ALLOWED_PATHS} can be written`);
}

// slop.toml points the CLI at the spec, and at the firmware and hardware folder of each node. Those
// paths stay relative and inside the project. The file is parsed, so no way of writing a key gets past
// the check. A slop.toml that does not parse is refused: no command could read it.
export function checkManifestPaths(text) {
  let doc;
  try {
    doc = parseToml(text);
  } catch (err) {
    throw bad(`slop.toml does not parse: ${String(err.message).split('\n', 1)[0]}`);
  }
  const check = (where, v) => {
    if (v === undefined) return;
    if (typeof v !== 'string' || v === '' || v.startsWith('/') || v.includes('\\') || /^[a-zA-Z]:/.test(v) || v.split('/').some((seg) => seg === '..')) {
      throw bad(`slop.toml: ${where} = ${JSON.stringify(v)} must be a relative path inside the project`);
    }
  };
  const tables = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((t) => t !== null && typeof t === 'object');
  check('spec', doc.spec);
  for (const [name, list] of [['node', tables(doc.node)], ['bench', tables(doc.bench)]]) {
    for (const t of list) for (const key of ['project', 'hardware']) check(`${name} ${key}`, t[key]);
  }
}

function checkFiles(files) {
  if (!Array.isArray(files) || files.length === 0) throw bad('apply needs at least one file');
  if (files.length > MAX_FILES) throw bad(`apply takes at most ${MAX_FILES} files`);
  const seen = new Set();
  return files.map((f) => {
    const path = checkPath(f?.path);
    if (typeof f.text !== 'string') throw bad(`${path}: text must be a string`);
    if (f.text.includes('\0')) throw bad(`${path}: text contains a NUL byte`);
    const bytes = Buffer.byteLength(f.text, 'utf8');
    if (bytes > MAX_FILE_BYTES) throw bad(`${path}: file too large, at most ${MAX_FILE_BYTES} bytes`);
    // `base` names the file that the user saw in the diff: its sha256, or null for a file that did not exist.
    if (f.base !== null && !(typeof f.base === 'string' && /^[0-9a-f]{64}$/.test(f.base))) throw bad(`${path}: base must be the sha256 of the file in the diff, or null for a new file`);
    if (path === 'slop.toml') checkManifestPaths(f.text);
    if (seen.has(path)) throw bad(`${path} appears twice`);
    seen.add(path);
    return { path, text: f.text, bytes, base: f.base };
  });
}

async function lstatOrNull(p) {
  try {
    return await lstat(p);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// No folder on the way, and not the file itself, may be a symlink. Returns false when the file does not exist.
async function checkNoSymlink(dir, rel) {
  const parts = rel.split('/');
  let cur = dir;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    const st = await lstatOrNull(cur);
    if (!st) return false;
    if (st.isSymbolicLink()) throw bad(`${rel}: the app does not read or write through a symlink`);
    if (i < parts.length - 1 && !st.isDirectory()) throw bad(`${rel}: ${parts.slice(0, i + 1).join('/')} is not a folder`);
    if (i === parts.length - 1 && !st.isFile()) throw bad(`${rel}: not a regular file`);
  }
  return true;
}

/** The file on disk, for the diff: { path, exists, text, sha256 }. A file that does not exist has text '' and sha256 null. */
export async function readProjectFile(dir, path) {
  checkPath(path);
  if (!(await checkNoSymlink(dir, path))) return { path, exists: false, text: '', sha256: null };
  const data = await readFile(join(dir, path));
  if (data.length > MAX_FILE_BYTES) throw bad(`${path}: the file on disk is larger than ${MAX_FILE_BYTES} bytes`);
  return { path, exists: true, text: data.toString('utf8'), sha256: sha256(data) };
}

/**
 * Writes the files of one Apply. Every check runs before the first write: the paths, the sizes, and
 * that each file on disk is still the one of the diff (`base`). Each file goes to a temp file first,
 * then all are renamed. If a temp write fails, the temp files are removed and no target changes.
 *
 * A rename can still fail halfway, for example on a file that another program holds. Then the error
 * carries `written`, the files that did change, and its message names them. The caller tells the
 * browsers and runs the check on what is on disk. Apply removes only temp files that it made itself.
 */
export async function applyFiles(dir, files, { renameFile = rename } = {}) {
  const list = checkFiles(files);
  for (const f of list) {
    const now = await readProjectFile(dir, f.path);
    if (now.sha256 !== f.base) {
      const what = now.exists ? (f.base === null ? 'exists now, but the diff showed a new file' : 'changed on disk after the diff was made') : 'is gone from the disk';
      throw Object.assign(bad(`${f.path} ${what}. Nothing was written. Look at the new diff, then apply again`), { stale: true });
    }
  }
  const staged = [];
  const dropTemp = async () => {
    for (const s of staged) if (!s.done) await rm(s.tmp, { force: true }).catch(() => {});
  };
  try {
    for (const f of list) {
      const target = join(dir, f.path);
      await mkdir(dirname(target), { recursive: true });
      const tmp = join(dirname(target), `.${basename(target)}.slop-apply-${randomBytes(6).toString('hex')}.tmp`);
      staged.push({ tmp, target, done: false, file: { path: f.path, bytes: f.bytes, sha256: sha256(f.text) } });
      await writeFile(tmp, f.text, { flag: 'wx' });
    }
  } catch (err) {
    await dropTemp();
    throw new Error(`could not write a temp file (${err.code ?? err.message}). Nothing was written`);
  }
  for (const s of staged) {
    try {
      await renameFile(s.tmp, s.target);
      s.done = true;
    } catch (err) {
      await dropTemp();
      const written = staged.filter((x) => x.done).map((x) => x.file);
      const rest = staged.filter((x) => !x.done).map((x) => x.file.path);
      const before = written.length ? `Written before that: ${written.map((f) => f.path).join(', ')}` : 'Nothing was written';
      throw Object.assign(new Error(`could not write ${s.file.path} (${err.code ?? err.message}). ${before}. Not written: ${rest.join(', ')}`), { written });
    }
  }
  return staged.map((s) => s.file);
}
