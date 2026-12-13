// The Report stage on the backend (#44): the signed report of each node and the public key to check it with.
// The backend reads files only. It never signs, and it never opens a serial port: the browser reads the board.
// The public key is read from the same folder that `slop report sign` writes it to, in the same order.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { parse as parseToml } from 'smol-toml';
import { readText } from './project.mjs';

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const notFound = (what) => Object.assign(new Error(`not found: ${what}`), { status: 404 });
const PUBLIC_KEY = /^[0-9a-f]{64}$/;

/** The folder of the signing key: SLOP_KEY_DIR, then XDG_CONFIG_HOME/slop, then ~/.config/slop. */
export function keyDir(env = process.env, home = homedir) {
  if (env.SLOP_KEY_DIR) return env.SLOP_KEY_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'slop');
  const h = env.HOME || home();
  return h ? join(h, '.config', 'slop') : null;
}

/** The public key as 64 hex digits, or null when this machine has none. */
export async function publicKey(env = process.env) {
  const dir = keyDir(env);
  if (!dir) return null;
  try {
    const text = (await readFile(join(dir, 'signing.pub'), 'utf8')).trim().toLowerCase();
    return PUBLIC_KEY.test(text) ? text : null;
  } catch {
    return null;
  }
}

async function nodes(root) {
  const toml = parseToml(await readText(root, 'slop.toml'));
  return (Array.isArray(toml.node) ? toml.node : []).filter((n) => NAME.test(n?.name ?? '')).map((n) => ({ name: n.name, target: typeof n.target === 'string' ? n.target : null }));
}

/** Which node has a report on disk: [{ node, target, report: bool }]. */
async function list(root) {
  const out = [];
  for (const n of await nodes(root)) {
    const text = await readText(root, `out/${n.name}/report.json`).catch(() => null);
    out.push({ node: n.name, target: n.target, report: text !== null });
  }
  return { nodes: out };
}

/** The report text of one node and the public key. The page checks the signature itself. */
async function one(root, name, env) {
  const node = (await nodes(root)).find((n) => n.name === name);
  if (!node) throw notFound(`node ${name}`);
  const text = await readText(root, `out/${node.name}/report.json`).catch(() => null);
  return { node: node.name, target: node.target, report: text, publicKey: await publicKey(env) };
}

/** The `/api/report` routes. `project` in the query names a project id. The first is the default. */
export function createReportApi({ projects, env = process.env }) {
  const roots = new Map();
  const rootOf = async (url) => {
    const id = url.searchParams.get('project') ?? projects[0].id;
    const p = projects.find((x) => x.id === id);
    if (!p) throw notFound(`project ${id}`);
    if (!roots.has(p.id)) roots.set(p.id, await realpath(p.dir));
    return roots.get(p.id);
  };
  return {
    '/api/report': async (url) => list(await rootOf(url)),
    '/api/report/node': async (url) => one(await rootOf(url), url.searchParams.get('node') ?? '', env),
  };
}
