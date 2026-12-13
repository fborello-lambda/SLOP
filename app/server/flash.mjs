// The Flash stage on the backend: what each board of slop.toml can flash, and the merged image bytes.
// The backend only reads out/<node>/. It never opens a serial port: the browser flashes over Web Serial,
// and a person picks the port. The bench is refused here too, by the same rule as the page.
import { lstat, readFile, realpath } from 'node:fs/promises';
import { parse as parseToml } from 'smol-toml';
import { flashPlan } from '../public/lib/flash.mjs';
import { readText, safePath } from './project.mjs';

// The largest merged image served: the flash of the biggest board on the bench is 16 MB.
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

const notFound = (what) => Object.assign(new Error(`not found: ${what}`), { status: 404 });
const NAME = /^[a-z][a-z0-9_]{0,31}$/;

async function boardsOf(root) {
  const toml = parseToml(await readText(root, 'slop.toml'));
  const nodes = (Array.isArray(toml.node) ? toml.node : []).filter((n) => NAME.test(n?.name ?? ''))
    .map((n) => ({ kind: 'node', name: n.name, target: typeof n.target === 'string' ? n.target : null }));
  const bench = toml.bench ? { kind: 'bench', name: 'bench', target: typeof toml.bench.target === 'string' ? toml.bench.target : null } : null;
  return { nodes, bench };
}

async function manifestOf(root, name) {
  try {
    return JSON.parse(await readText(root, `out/${name}/manifest.json`));
  } catch {
    return null;
  }
}

async function plans(root) {
  const { nodes, bench } = await boardsOf(root);
  const boards = [];
  for (const n of nodes) boards.push(flashPlan(n, await manifestOf(root, n.name)));
  // The bench is listed so the page can say why it is not offered.
  if (bench) boards.push(flashPlan(bench, null));
  return { boards, bench: bench ? { target: bench.target } : null };
}

async function image(root, name) {
  const { nodes } = await boardsOf(root);
  const node = nodes.find((n) => n.name === name);
  if (!node) throw notFound(`node ${name}`);
  const plan = flashPlan(node, await manifestOf(root, node.name));
  if (!plan.ok) throw notFound(`image of ${name}`);
  const file = await safePath(root, `out/${node.name}/${plan.image.file}`);
  const st = await lstat(file);
  // The bytes must be the ones the manifest describes, or the MD5 check on the board fails later anyway.
  if (!st.isFile() || st.size !== plan.image.size || st.size > MAX_IMAGE_BYTES) throw notFound(plan.image.file);
  return readFile(file);
}

/** The `/api/flash` routes. `project` in the query names a project id. The first is the default. */
export function createFlashApi({ projects }) {
  const roots = new Map();
  const rootOf = async (url) => {
    const id = url.searchParams.get('project') ?? projects[0].id;
    const p = projects.find((x) => x.id === id);
    if (!p) throw notFound(`project ${id}`);
    if (!roots.has(p.id)) roots.set(p.id, await realpath(p.dir));
    return roots.get(p.id);
  };
  return {
    '/api/flash': async (url) => plans(await rootOf(url)),
    '/api/flash/image': async (url) => image(await rootOf(url), url.searchParams.get('node') ?? ''),
  };
}
