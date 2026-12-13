// Read-only project data for the page: the manifest, what each stage has on disk, the spec files, each
// node's module next to its generated logic, the diagrams, the board drawings, the build manifests and
// the proof. Every path comes from the manifest or a checked name, and must stay inside the project
// folder without a symlink.
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { STAGES } from '../public/lib/stages.mjs';
import { flashPlan } from '../public/lib/flash.mjs';

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const DOT_FILE = /^[a-z][a-z0-9_]{0,31}\.dot$/;
const SVG_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.svg$/;
const HEX64 = /^[0-9a-f]{64}$/;
export const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_SVG_BYTES = 8 * MAX_TEXT_BYTES;
// Diagrams of the demo system, shown until `slop gen` writes out/gen/ (issue #11).
const REFERENCE = join(dirname(fileURLToPath(import.meta.url)), 'reference');

const notFound = (what) => Object.assign(new Error(`not found: ${what}`), { status: 404 });

// Resolves rel inside root. Refuses a path that leaves root or passes through a symlink, so a link in
// out/ cannot show another file.
export async function safePath(root, rel) {
  const file = resolve(root, String(rel));
  if (!file.startsWith(root + sep)) throw notFound(rel);
  let at = root;
  for (const part of relative(root, file).split(sep)) {
    at = join(at, part);
    const st = await lstat(at).catch(() => null);
    if (!st || st.isSymbolicLink()) throw notFound(rel);
  }
  return file;
}

export async function readText(root, rel, max = MAX_TEXT_BYTES) {
  const file = await safePath(root, rel);
  const st = await lstat(file);
  if (!st.isFile() || st.size > max) throw notFound(rel);
  return readFile(file, 'utf8');
}

const tryText = (root, rel, max) => readText(root, rel, max).catch(() => null);

async function listDir(root, rel, pattern) {
  try {
    return (await readdir(await safePath(root, rel))).filter((f) => pattern.test(f)).sort();
  } catch {
    return [];
  }
}

function logicFiles(node) {
  if (node.kind === 'bench') return [`${node.project}/components/plant/plant.c`, `${node.project}/components/plant/plant.h`];
  if (node.lang === 'rust') return [`${node.project}/src/logic.rs`];
  return [`${node.project}/components/logic/logic.c`, `${node.project}/components/logic/logic.h`];
}

function createProject(dir) {
  let real = null;
  const root = async () => (real ??= await realpath(dir));

  async function manifest() {
    const r = await root();
    const text = await tryText(r, 'slop.toml');
    if (text === null) throw notFound('slop.toml');
    let toml;
    try {
      toml = parseToml(text);
    } catch (err) {
      // The page must say that the file is broken, not that it is missing.
      throw Object.assign(notFound('slop.toml'), { problem: `slop.toml does not parse: ${String(err.message).split('\n', 1)[0]}` });
    }
    const str = (v) => (typeof v === 'string' ? v : null);
    const isName = (v) => typeof v === 'string' && NAME.test(v);
    const nodes = (Array.isArray(toml.node) ? toml.node : []).filter((n) => isName(n?.name)).map((n) => ({
      kind: 'node', name: n.name, id: n.id, target: str(n.target), lang: n.lang === 'rust' ? 'rust' : 'c', project: str(n.project), hardware: str(n.hardware),
    }));
    const b = toml.bench;
    // The module name goes into a pattern, so only a plain name counts.
    const module = isName(b?.module) ? b.module : null;
    const bench = b ? { kind: 'bench', name: 'bench', id: b.id, module, target: str(b.target), lang: 'c', project: str(b.project) } : null;
    return { r, spec: str(toml.spec), invariant: str(toml.invariant), nodes, bench };
  }

  function findNode(m, name) {
    const node = name === 'bench' ? m.bench : m.nodes.find((n) => n.name === name);
    if (!node) throw notFound(`node ${name}`);
    return node;
  }

  // The system spec and every file it imports with `from "./<file>"`, the system spec first.
  async function specFiles(m) {
    if (!m.spec) return [];
    const folder = dirname(m.spec);
    const files = [];
    const queue = [basename(m.spec)];
    while (queue.length > 0 && files.length < 64) {
      const name = queue.shift();
      const path = join(folder, name).split(sep).join('/');
      if (files.some((f) => f.path === path)) continue;
      const text = await tryText(m.r, path);
      files.push({ path, text });
      for (const imp of (text ?? '').matchAll(/\bfrom\s+"\.\/([A-Za-z0-9_]+)"/g)) queue.push(`${imp[1]}.qnt`);
    }
    return files;
  }

  async function diagrams(m) {
    const out = [];
    for (const f of await listDir(m.r, 'out/gen', DOT_FILE)) {
      const dot = await tryText(m.r, `out/gen/${f}`);
      if (dot !== null) out.push({ name: basename(f, '.dot'), dot, sample: false });
    }
    if (out.length > 0) return out;
    for (const name of [...m.nodes.map((n) => n.name), 'system']) {
      const dot = await readFile(join(REFERENCE, `${name}.dot`), 'utf8').catch(() => null);
      if (dot !== null) out.push({ name, dot, sample: true });
    }
    return out;
  }

  async function boards(m) {
    const out = [];
    for (const n of m.nodes.filter((x) => x.hardware)) {
      // The hash of the KiCad files is in the build manifest of the node, when `slop build` has run.
      let hash = null;
      try {
        hash = JSON.parse(await readText(m.r, `out/${n.name}/manifest.json`)).hardware_sha256;
      } catch {}
      out.push({ node: n.name, hardware: n.hardware, svgs: await listDir(m.r, `out/hardware/${n.name}`, SVG_FILE), hardware_sha256: HEX64.test(hash) ? hash : null });
    }
    return out;
  }

  async function builds(m) {
    const out = [];
    for (const n of m.nodes) {
      let man = null;
      try {
        man = JSON.parse(await readText(m.r, `out/${n.name}/manifest.json`));
      } catch {}
      // Only a manifest of this node with both hashes and the merged image counts as a build.
      const merged = man?.merged;
      const built = man?.node === n.name && HEX64.test(man.spec_sha256) && HEX64.test(man.logic_sha256)
        && typeof merged?.file === 'string' && Number.isSafeInteger(merged.size);
      out.push({
        node: n.name,
        target: n.target,
        lang: n.lang,
        built,
        idf_version: built && typeof man.idf_version === 'string' ? man.idf_version : null,
        spec_sha256: built ? man.spec_sha256 : null,
        logic_sha256: built ? man.logic_sha256 : null,
        image: built ? { file: merged.file, size: merged.size } : null,
      });
    }
    return out;
  }

  async function proof(m) {
    let p = null;
    try {
      p = JSON.parse(await readText(m.r, 'out/proof.json'));
    } catch {}
    if (p === null || typeof p !== 'object') throw notFound('out/proof.json');
    // The page shows these as they are: what the proof covers must not be reworded.
    return { backend: p.backend, spec: p.spec, invariant: p.invariant, scope: p.scope, result: p.result, beta: p.beta };
  }

  return {
    /** The manifest. A slop.toml that does not parse gives `problem` in place of an error. */
    async info() {
      try {
        const m = await manifest();
        return { spec: m.spec, invariant: m.invariant, nodes: m.nodes, bench: m.bench };
      } catch (err) {
        if (!err.problem) throw err;
        return { problem: err.problem, spec: null, invariant: null, nodes: [], bench: null };
      }
    },

    /**
     * What each stage has on disk: { [stage]: { status, note, text? } }. A stage with no backend yet says so.
     * "ondisk" means the files exist. Nothing here compares them with the spec.
     */
    async stages() {
      const out = {};
      for (const s of STAGES) if (s.notYet) out[s.id] = { status: 'notyet', note: `not built yet (#${s.notYet})` };
      // The LARP stage shows the live bench log. A board run of a trace is not saved to disk yet.
      out.larp = { status: 'todo', note: 'no board run yet. The bench log is live in this stage' };
      let m;
      try {
        m = await manifest();
      } catch (err) {
        const note = err.problem ?? 'the project has no slop.toml yet';
        for (const id of ['diagram', 'spec', 'logic', 'hardware', 'build', 'flash', 'proof', 'report']) out[id] = { status: 'todo', note };
        return out;
      }
      const count = (n, of, what) => `${n} of ${of} ${what}`;
      const d = await diagrams(m);
      out.diagram = d.length === 0 ? { status: 'todo', note: 'no diagram yet' }
        : d[0].sample ? { status: 'sample', note: 'reference diagrams of the demo, not made from this spec' }
          : { status: 'ondisk', note: `${d.length} from out/gen` };
      const spec = await specFiles(m);
      out.spec = spec.length > 0 && spec[0].text !== null ? { status: 'ondisk', note: `${m.spec}, invariant ${m.invariant ?? 'not set'}` } : { status: 'todo', note: 'no spec file yet' };
      const all = [...m.nodes, ...(m.bench ? [m.bench] : [])];
      let generated = 0;
      for (const n of all) {
        const texts = await Promise.all(logicFiles(n).map((f) => tryText(m.r, f)));
        if (texts.every((t) => t !== null)) generated++;
      }
      out.logic = { status: generated === all.length && all.length > 0 ? 'ondisk' : 'todo', note: count(generated, all.length, 'generated') };
      const b = await boards(m);
      out.hardware = b.length === 0 ? { status: 'todo', note: 'no node has a custom board' }
        : { status: b.every((x) => x.svgs.length > 0) ? 'ondisk' : 'todo', note: count(b.filter((x) => x.svgs.length > 0).length, b.length, 'boards drawn') };
      const built = (await builds(m)).filter((x) => x.built).length;
      out.build = { status: built === m.nodes.length && built > 0 ? 'ondisk' : 'todo', note: `${count(built, m.nodes.length, 'nodes built')}, hashes not compared with the spec` };
      // Flash (#42): a node whose build manifest names a valid merged image. The bench is never flashed here.
      let flashable = 0;
      for (const n of m.nodes) {
        const man = await tryText(m.r, `out/${n.name}/manifest.json`);
        let parsed = null;
        try {
          parsed = JSON.parse(man);
        } catch {}
        if (flashPlan(n, parsed).ok) flashable++;
      }
      out.flash = { status: flashable > 0 ? 'ready' : 'todo', note: count(flashable, m.nodes.length, 'images ready to flash') };
      // Report (#44): a signed report on disk says only that the file exists. The page checks the signature and the board.
      let reports = 0;
      for (const n of m.nodes) if ((await tryText(m.r, `out/${n.name}/report.json`)) !== null) reports++;
      out.report = { status: reports > 0 ? 'ondisk' : 'todo', note: `${count(reports, m.nodes.length, 'reports signed')}, signature and board not checked until you run the check` };
      // The proof status is the result in the file, never more.
      const p = await proof(m).catch(() => null);
      out.proof = p?.result === 'proved' ? { status: 'pass', text: 'proved', note: 'beta, from out/proof.json' }
        : p?.result === 'not_proved' ? { status: 'fail', text: 'not proved', note: 'beta, from out/proof.json' }
          : { status: 'todo', note: p ? 'out/proof.json has no known result' : 'no proof yet' };
      return out;
    },

    diagrams: async () => diagrams(await manifest()),

    async spec() {
      const m = await manifest();
      return { spec: m.spec, invariant: m.invariant, files: await specFiles(m) };
    },

    /** The spec module of one node next to the logic that `slop gen` made from it. */
    async sources(name) {
      const m = await manifest();
      const node = findNode(m, name);
      const module = node.kind === 'bench' ? node.module : node.name;
      const spec = module === null ? null : (await specFiles(m)).find((f) => new RegExp(`^\\s*module\\s+${module}\\b`, 'm').test(f.text ?? ''));
      const files = spec ? [{ ...spec, role: 'spec' }] : [];
      for (const path of logicFiles(node)) files.push({ path, role: 'logic', text: await tryText(m.r, path) });
      return { node: node.name, module, lang: node.lang, files };
    },

    hardware: async () => boards(await manifest()),

    async hardwareSvg(name, file) {
      const m = await manifest();
      const node = findNode(m, name);
      if (!node.hardware || !SVG_FILE.test(file ?? '')) throw notFound(file);
      return { svg: await readText(m.r, `out/hardware/${node.name}/${file}`, MAX_SVG_BYTES) };
    },

    builds: async () => builds(await manifest()),
    proof: async () => proof(await manifest()),
  };
}

/** The `/api` routes of the project data. `project` in the query names a project id. The first is the default. */
export function createProjectApi({ projects }) {
  const made = new Map();
  const of = (url) => {
    const id = url.searchParams.get('project') ?? projects[0].id;
    const p = projects.find((x) => x.id === id);
    if (!p) throw notFound(`project ${id}`);
    if (!made.has(p.id)) made.set(p.id, createProject(p.dir));
    return made.get(p.id);
  };
  const q = (url, key) => url.searchParams.get(key) ?? '';
  const routes = {
    '/api/project': (url) => of(url).info(),
    '/api/stages': (url) => of(url).stages(),
    '/api/diagrams': (url) => of(url).diagrams(),
    '/api/spec': (url) => of(url).spec(),
    '/api/sources': (url) => of(url).sources(q(url, 'node')),
    '/api/hardware': (url) => of(url).hardware(),
    '/api/hardware/svg': (url) => of(url).hardwareSvg(q(url, 'node'), q(url, 'file')),
    '/api/build': (url) => of(url).builds(),
    '/api/proof': (url) => of(url).proof(),
  };
  // Async, so an unknown project is a rejection like every other failure.
  return Object.fromEntries(Object.entries(routes).map(([path, fn]) => [path, async (url) => fn(url)]));
}
