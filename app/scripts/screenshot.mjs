// Takes one picture of every stage of the page, at desktop and at phone width, with a headless Chrome
// or Edge over the DevTools protocol. Use it with demo-ui.mjs.
//
//   node app/scripts/screenshot.mjs "<launch link>" <out folder>
//
// It prints one line per stage with the status the rail shows, then every console error and page
// exception. It exits with 1 when a stage has no status, the page is wider than the screen, or the page
// reported an error.
//
// It needs Chrome, Chromium or Edge on the machine: CHROME=<path> picks one. It installs nothing. It uses
// a throwaway profile folder, deleted at the end, and the DevTools port CDP_PORT (default 9333) on
// 127.0.0.1 only.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: node app/scripts/screenshot.mjs "<launch link>" <out folder>');
  process.exit(2);
}
const SIZES = [
  { name: 'desktop', width: 1440, height: 900, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
];
const BROWSERS = [
  process.env.CHROME,
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];
const bin = BROWSERS.find((p) => p && existsSync(p));
if (!bin) {
  console.error('no Chrome, Chromium or Edge found: set CHROME=<path>');
  process.exit(2);
}
const port = Number(process.env.CDP_PORT ?? 9333);
// Another browser on this port would answer in place of ours, with its own pages.
if (await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false)) {
  console.error(`port ${port} already has a DevTools browser: close it, or set CDP_PORT`);
  process.exit(2);
}
const profile = await mkdtemp(join(tmpdir(), 'slop-shot-'));
const browser = spawn(bin, [
  '--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
// On Windows the program we start hands over to another process, so a kill does not reach the browser.
// The browser closes itself on this DevTools command.
let closeBrowser = async () => {};

try {
  let targets = null;
  for (let i = 0; i < 40 && !targets; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    } catch {
      await sleep(250);
    }
  }
  if (!targets) throw new Error(`the browser did not open port ${port}`);
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error('no DevTools connection'));
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') {
      problems.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      problems.push(`console error: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      problems.push(`browser error: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    }
  };
  // A browser that stops answering must not hang the script.
  const call = (method, params = {}) => new Promise((ok, fail) => {
    const n = ++id;
    const timer = setTimeout(() => fail(new Error(`the browser did not answer ${method}`)), 20000);
    pending.set(n, (m) => {
      clearTimeout(timer);
      ok(m);
    });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  closeBrowser = () => Promise.race([call('Browser.close').catch(() => {}), sleep(3000)]);
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(`the page could not run: ${expression}`);
    return r.result.result.value;
  };

  await mkdir(out, { recursive: true });
  await call('Runtime.enable');
  await call('Log.enable');
  await call('Page.enable');
  await call('Emulation.setScrollbarsHidden', { hidden: true });
  let first = true;
  for (const size of SIZES) {
    await call('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
    // The launch link works one time. After it the session cookie opens the page.
    await call('Page.navigate', { url: first ? url : new URL('/', url).href });
    first = false;
    await sleep(3000);
    const stages = await evaluate(`[...document.querySelectorAll('#rail [data-stage]')].map((b) => b.dataset.stage)`);
    if (stages.length === 0) problems.push(`${size.name}: the rail shows no stage`);
    for (const stage of stages) {
      await evaluate(`document.querySelector('#rail [data-stage="${stage}"]').click()`);
      await sleep(900);
      const seen = await evaluate(`(() => {
        const b = document.querySelector('#rail [data-stage="${stage}"]');
        const shown = (el) => el.getClientRects().length > 0;
        return {
          label: b.querySelector('.l').firstChild.textContent,
          status: b.querySelector('.s').textContent,
          summary: shown(document.getElementById('rail-summary')) ? document.getElementById('rail-summary').textContent : null,
          railShown: shown(b),
          chat: shown(document.getElementById('chat')),
          panel: shown(document.getElementById('panel')),
          wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      })()`);
      if (!seen.status) problems.push(`${size.name} ${stage}: no status`);
      // The status must be on the screen: in the rail, or in the summary line when the rail is closed.
      if (!seen.railShown && !(seen.summary ?? '').includes(seen.status)) problems.push(`${size.name} ${stage}: the status is not on the screen`);
      if (!seen.chat && !seen.panel) problems.push(`${size.name} ${stage}: neither the chat nor the stage is on the screen`);
      if (seen.wide > 0) problems.push(`${size.name} ${stage}: the page is ${seen.wide} px wider than the screen`);
      const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const file = join(out, `${size.name}-${String(stages.indexOf(stage) + 1).padStart(2, '0')}-${stage}.png`);
      await writeFile(file, Buffer.from(shot.result.data, 'base64'));
      console.log(`${size.name.padEnd(8)}${seen.label.padEnd(14)}${seen.status.padEnd(18)}${seen.chat ? 'chat ' : ''}${seen.panel ? 'panel' : ''}`);
    }
    if (size.mobile) {
      // The list of stages, open, as a person sees it after a tap on the summary.
      await evaluate(`(document.getElementById('rail-box').open = true)`);
      await sleep(300);
      const shot = await call('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(out, `${size.name}-00-stages.png`), Buffer.from(shot.result.data, 'base64'));
    }
  }
} finally {
  await closeBrowser();
  browser.kill();
  await sleep(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}
for (const p of problems) console.log(p);
console.log(problems.length === 0 ? `saved the pictures to ${out}` : `${problems.length} problem(s)`);
process.exit(problems.length === 0 ? 0 : 1);
