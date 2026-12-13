// Checks on the built page in out/. They are skipped until `pnpm --filter landing-page build` has run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LIMITS } from '../content/limits.ts';
import { DEFAULT_APP_URL } from '../lib/app-url.ts';

const INDEX = fileURLToPath(new URL('../out/index.html', import.meta.url));
const built = existsSync(INDEX);
const skip = built ? false : 'no out/ folder: run the build first';
const html = built ? readFileSync(INDEX, 'utf8') : '';
// React writes an apostrophe in text as &#x27;.
const shown = (s) => s.replaceAll("'", '&#x27;');

test('the built page has one SLOP launch link, and it opens the app', { skip: skip || (process.env.SLOP_APP_URL === 'off' && 'the app is off') }, () => {
  const links = html.match(/<a [^>]*id="slop-launch"[^>]*>/g) || [];
  assert.equal(links.length, 1);
  const href = links[0].match(/href="([^"]+)"/)[1];
  assert.match(href, /^https?:\/\//);
  // The default build points at the address the app server prints, with no token in it.
  if (!process.env.SLOP_APP_URL) assert.equal(href, DEFAULT_APP_URL);
});

test('with SLOP_APP_URL=off the SLOP button is greyed out and links nowhere', { skip: skip || (process.env.SLOP_APP_URL !== 'off' && 'the app is on') }, () => {
  assert.match(html, /<span class="slop off" id="slop-launch" aria-disabled="true">/);
  assert.doesNotMatch(html, new RegExp(DEFAULT_APP_URL));
});

test('the built page is readable before any script runs', { skip }, () => {
  // the drawing, the real recalls, the code and the use cases are in the HTML itself
  for (const s of ['ESP32', 'SW1 · BUTTON', 'Before: main.c', 'After: dose.qnt', 'drop_pill', 'More than once.', 'Z-1484-06', 'Infusion pump', ...LIMITS.map(shown)]) {
    assert.ok(html.includes(s), `not in out/index.html: ${s}`);
  }
});

test('the built page loads only its own files', { skip }, () => {
  assert.deepEqual(html.match(/<(?:link|script|img|source)\b[^>]*\b(?:src|href)="https?:[^"]*"/g) || [], []);
});
