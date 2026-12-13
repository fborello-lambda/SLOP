// Serves the page with demo data, so a person can look at every stage without an agent, a build or a
// board. It is for layout checks and screenshots.
//
//   node app/scripts/demo-ui.mjs                      # prints a launch link, PORT defaults to 5199
//   node app/scripts/screenshot.mjs "<link>" out/ui   # one picture per stage, desktop and phone width
//
// What it does: copies slop.toml, the Quint specs and the generated logic of this repo into a temporary
// project folder, adds demo files under out/ (two build manifests, a board drawing, a proof file marked
// as demo data), and starts the real HTTP server on it. The chat is scripted: every browser that connects
// gets one short turn, and a message gets the same turn back. The turn proposes three files, so the Apply
// cards show: a spec file and slop.toml with a small diff, and a path that the app refuses.
//
// What it does not do: it starts no agent, runs no slop command, opens no serial port and writes nothing
// to this repo. Apply writes nothing either: it answers with scripted messages that say so. The hashes
// and the proof result in out/ are made up, and say so.
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readProjectFile } from '../server/files.mjs';
import { createHub } from '../server/hub.mjs';
import { startAppServer } from '../server/http.mjs';
import { createProjectApi } from '../server/project.mjs';
import { allowedPath } from '../public/lib/proposals.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.PORT ?? 5199);
if (port === 5173) throw new Error('Use another port: 5173 is the real app.');

const root = await mkdtemp(join(tmpdir(), 'slop-demo-ui-'));
// The folder goes away however the script ends, also when a step below fails.
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
const put = async (rel, text) => {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), text);
};
const demoHash = (what) => createHash('sha256').update(`demo ${what}`).digest('hex');

// The tank gets a custom board here, so the hardware stage has something to show.
const toml = (await readFile(join(repo, 'slop.toml'), 'utf8')).replace(/^# hardware = "hardware\/tank".*$/m, 'hardware = "hardware/tank"');
await put('slop.toml', toml);
await cp(join(repo, 'quint/tank_pump'), join(root, 'quint/tank_pump'), { recursive: true, filter: (src) => !src.endsWith('.mjs') });
for (const dir of ['firmware/controller/components/logic', 'firmware/tank/components/logic', 'firmware/cistern/components/logic', 'firmware/bench/components/plant']) {
  if (existsSync(join(repo, dir))) await cp(join(repo, dir), join(root, dir), { recursive: true });
}

const manifest = (node, target, extra = {}) => JSON.stringify({
  version: 0,
  node,
  target,
  project: `firmware/${node}`,
  idf_version: 'demo',
  spec_sha256: demoHash('spec'),
  logic_sha256: demoHash(`logic ${node}`),
  ...extra,
  merged: { role: 'merged', file: `${node}_merged.bin`, offset: 0, size: 1048576, sha256: demoHash(`image ${node}`), md5: '' },
}, null, 2);
await put('out/controller/manifest.json', manifest('controller', 'esp32s3'));
await put('out/tank/manifest.json', manifest('tank', 'esp32c3', { hardware_sha256: demoHash('hardware tank') }));
await put('out/hardware/tank/tank-schematic.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 200" font-family="monospace" font-size="13">
  <rect width="420" height="200" fill="#fff" stroke="#1a2530"/>
  <rect x="40" y="50" width="120" height="100" fill="none" stroke="#1a2530" stroke-width="2"/>
  <text x="58" y="105">ESP32-C3</text>
  <rect x="270" y="70" width="110" height="60" fill="none" stroke="#1a2530" stroke-width="2"/>
  <text x="284" y="105">level sensor</text>
  <path d="M160 100 H270" stroke="#2f7fc1" stroke-width="2"/>
  <text x="120" y="185">demo drawing, not a real board</text>
</svg>
`);
await put('out/proof.json', JSON.stringify({
  backend: 'veil',
  spec: 'quint/tank_pump/system_v2.qnt',
  invariant: 'safe',
  scope: 'demo data: no proof ran',
  result: 'not_proved',
  beta: true,
}, null, 2));

// The proposals come from the real files with a few lines changed, so each diff is small. A change that
// no longer finds its line stops the script: a silent miss would show an empty diff.
function edit(name, text, changes) {
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`the demo proposal no longer fits ${name}: ${JSON.stringify(from)} is gone`);
    text = text.replace(from, to);
  }
  return text.endsWith('\n') ? text : `${text}\n`;
}
const SPEC = 'quint/tank_pump/system_v2.qnt';
const specText = edit(SPEC, await readFile(join(repo, SPEC), 'utf8'), [
  ['// Thin wrapper over system_common.qnt that selects controller_v2.', '// Thin wrapper over system_common.qnt that selects controller_v2.\n// Demo proposal. Nobody applies it.'],
  ['  // Helpers for tests and relay_sweep.mjs.', '  // Helpers for the tests.'],
  ['  // ---------- version 2 tests ----------', '  // ---------- tests of version 2 (demo change) ----------'],
]);
const tomlText = edit('slop.toml', toml, [['max_samples = 1000', 'max_samples = 2000']]);
const fence = (lang, path, text) => `\`\`\`${lang} file=${path}\n${text}\`\`\``;

const PROJECT = '.';
const turn = [
  { type: 'turn_start' },
  { type: 'text', text: 'This is a scripted demo turn. No agent wrote it and no tool ran.' },
  { type: 'tool_call', id: 't1', server: 'slop', tool: 'check', input: {} },
  { type: 'tool_result', id: 't1', ok: true, text: 'check: holds (demo, nothing was checked)' },
  { type: 'tool_call', id: 't2', server: 'slop', tool: 'generate', input: {} },
  { type: 'tool_result', id: 't2', ok: false, text: 'generate is not available yet.' },
  { type: 'text', text: 'The lines above show how a tool call and its result look. They are not results.' },
  {
    type: 'text',
    text: [
      'Demo proposals. The page shows each file as a card. The app refuses the path of the first one:',
      fence('c', 'firmware/controller/components/logic/logic.c', '/* Demo: a generated file. The app never writes it. */\n'),
      'Apply writes nothing in this demo. It only shows how the cards and the check result look.',
      fence('toml', 'slop.toml', tomlText),
      fence('quint', SPEC, specText),
    ].join('\n'),
  },
  { type: 'tool_call', id: 't3', server: 'slop', tool: 'ask_user', input: { question: 'Demo question: what must the tank never do?', choices: ['overflow', 'run dry'] } },
  { type: 'tool_result', id: 't3', ok: true, text: 'ask_user: asked_in_chat' },
  { type: 'question', question: 'Demo question: what must the tank never do?', choices: ['overflow', 'run dry'] },
  { type: 'turn_end' },
];

const hub = createHub();
let playing = [];
function play() {
  for (const t of playing) clearTimeout(t);
  playing = turn.map((event, i) => setTimeout(() => hub.publish({ type: 'agent', project: PROJECT, event }), 300 + i * 150));
}
hub.status('slop', () => false);
hub.status('demo', () => true); // the page says "Demo data" in its header
hub.status('agent', () => 'demo');
hub.status('projects', () => [{ id: PROJECT, busy: false }]);
hub.handle('chat', async () => {
  play();
  return {};
});
hub.handle('cancel', async () => ({}));
// Apply in the demo writes NOTHING. It answers as the backend does, then sends the messages that follow a
// real write, with a check result that says what did not happen.
hub.handle('apply', async (m) => {
  const list = Array.isArray(m.files) ? m.files : [];
  if (list.length === 0) throw new Error('apply needs at least one file');
  const files = list.map((f) => {
    if (!allowedPath(f?.path) || typeof f.text !== 'string') throw new Error(`path not allowed: ${JSON.stringify(f?.path)}`);
    return { path: f.path, bytes: Buffer.byteLength(f.text), sha256: createHash('sha256').update(f.text).digest('hex') };
  });
  // Not in `playing`: a second browser that connects must not cancel these.
  const later = (ms, msg) => setTimeout(() => hub.publish({ ...msg, project: PROJECT }), ms).unref();
  later(50, { type: 'files', files });
  later(200, { type: 'check', state: 'running' });
  later(1200, { type: 'check', state: 'done', ok: null, code: null, text: 'Demo, nothing was written and nothing was checked. The file on disk is the same as before.' });
  return { files };
});
hub.handle('reset', async () => {
  hub.publish({ type: 'agent', project: PROJECT, event: { type: 'reset' } });
  return {};
});

const server = await startAppServer({
  hub: {
    ...hub,
    connect(client) {
      play();
      return hub.connect(client);
    },
  },
  publicDir: join(repo, 'app/public'),
  // The file on disk for a diff comes from the real reader. It only reads.
  api: { ...createProjectApi({ projects: [{ id: PROJECT, dir: root }] }), '/api/file': async (url) => readProjectFile(root, url.searchParams.get('path') ?? '') },
  port,
});
console.log(`SLOP demo page on ${server.url}. Demo data only: no agent, no board.`);
console.log(`Open this link once: ${server.launchUrl()}`);

const stop = async () => {
  for (const t of playing) clearTimeout(t);
  await server.close();
  process.exit(0);
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
