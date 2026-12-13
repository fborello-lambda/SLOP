// Checks on the source of the page: what it claims, and what it is allowed to load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../content/commands.ts';
import { LIMITS } from '../content/limits.ts';
import { REPO_URL } from '../content/site.ts';
import { DEFAULT_APP_URL } from '../lib/app-url.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

// Every source file of the page, as paths relative to the package with forward slashes.
function tree(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? tree(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
}
const SOURCES = ['app', 'components', 'content', 'lib', 'styles'].flatMap(tree);
const text = Object.fromEntries(SOURCES.map((f) => [f, read(f)]));

test('the limits are the Limits list of the README, word for word', () => {
  const section = read('../README.md').split(/^## Limits$/m)[1].split(/^## /m)[0];
  const readme = [...section.matchAll(/^- (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(LIMITS, readme);
});

test('a command says "runs today" only when its module is in the repo', () => {
  for (const c of COMMANDS.filter((c) => c.runs)) {
    assert.ok(existsSync(join(ROOT, '..', c.module)), `${c.cmd} says it runs, but ${c.module} is missing`);
  }
  // no cli/ folder means no command at all
  if (!existsSync(join(ROOT, '../cli'))) assert.deepEqual(COMMANDS.filter((c) => c.runs), []);
});

test('the page says what is simulated and what needs JavaScript', () => {
  assert.match(text['components/bench/Bench.tsx'], /Simulated in your browser\. No board is connected\./);
  assert.match(text['components/site/Footer.tsx'], /The bench and the diagrams on this page are illustrations\. The Quint output is recorded\./);
  assert.match(text['app/page.tsx'], /<noscript><p[^>]*>The bench on this page needs JavaScript\. The text does not\.<\/p><\/noscript>/);
  for (const file of ['lib/sim.ts', 'lib/cloud.ts']) assert.match(text[file], /^\/\/ Illustration only/, file);
});

test('the page loads nothing from the network', () => {
  // Links to other sites are fine. Loading from them is not.
  const sources = [...text['content/dose.ts'].matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
  // The SVG namespace is a name, not a download.
  const allowed = new Set([REPO_URL, DEFAULT_APP_URL, 'http://www.w3.org/2000/svg', ...sources]);
  for (const [file, src] of Object.entries(text)) {
    for (const [url] of src.matchAll(/https?:\/\/[^\s"'`)<]+/g)) assert.ok(allowed.has(url), `${file} names ${url}`);
    assert.deepEqual(src.match(/\bfetch\(|\bimport\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|next\/font\/google|next\/script|next\/image/g) || [], [], file);
  }
});

test('every stylesheet is in the cascade order, once', () => {
  const sheets = SOURCES.filter((f) => f.endsWith('.css') && f !== 'app/globals.css').sort();
  const imported = [...text['app/globals.css'].matchAll(/@import "\.\.\/([^"]+)";/g)].map((m) => m[1]);
  assert.deepEqual([...imported].sort(), sheets);
  assert.equal(imported[0], 'styles/tokens.css');
  assert.equal(imported.at(-1), 'styles/modes.css', 'high contrast and reduced motion must come last');
});

test('every font the page ships has its licence listed', () => {
  const licences = read('fonts/LICENSES.md');
  const fonts = readdirSync(join(ROOT, 'fonts')).filter((f) => /\.woff2?$/.test(f));
  assert.equal(fonts.length, 4);
  for (const font of fonts) {
    assert.ok(licences.includes(`\`${font}\``), `${font} is missing from fonts/LICENSES.md`);
    assert.ok(text['app/fonts.ts'].includes(`"../fonts/${font}"`), `${font} is not loaded by app/fonts.ts`);
  }
});
