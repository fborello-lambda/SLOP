// The Flash stage (#42): pick a board, flash its merged image over Web Serial with esptool-js, then read
// the MD5 of the flash back and compare it with the build. The rules live in lib/flash.mjs; this file
// draws them and drives the board. A person picks the port in the browser dialog.
import { h } from './dom.js';
import { checkChip, checkMd5, checkSha256, looksLikeBench, percent, toHex, webSerialProblem } from '../lib/flash.mjs';

/**
 * One flasher for the page. `panel(data)` returns the stage content. While a flash runs, it returns the
 * same element, so a refresh of the page does not cut the flash or lose its log.
 * `imageUrl(node)` is the URL of the node's merged image.
 */
export function createFlasher({ imageUrl }) {
  let root = null;
  let busy = false;
  let picked = null;

  function panel(data) {
    if (busy && root) return [root];
    const problem = webSerialProblem(globalThis.navigator);
    const boards = data?.boards ?? [];
    const nodes = boards.filter((b) => !b.bench);
    const bench = boards.find((b) => b.bench);
    if (!nodes.some((b) => b.node === picked)) picked = (nodes.find((b) => b.ok) ?? nodes[0])?.node ?? null;
    const plan = nodes.find((b) => b.node === picked);

    const log = h('ol', { class: 'flash-log', 'aria-live': 'polite' });
    const bar = h('progress', { max: '100', value: '0', class: 'flash-progress' });
    const pct = h('span', { class: 'flash-pct' }, '');
    const verdict = h('p', { class: 'flash-verdict', role: 'status' });
    const say = (text) => log.append(h('li', {}, text));
    const progress = (n) => {
      bar.value = n;
      pct.textContent = `${n} %`;
    };
    const show = (ok, text) => {
      verdict.className = `flash-verdict ${ok ? 'ok' : 'bad'}`;
      verdict.textContent = text;
    };

    const go = h('button', { type: 'button', disabled: Boolean(problem) || !plan?.ok }, 'Connect and flash');
    go.addEventListener('click', async () => {
      busy = true;
      go.disabled = true;
      log.replaceChildren();
      verdict.textContent = '';
      verdict.className = 'flash-verdict';
      progress(0);
      try {
        const r = await flash({ plan, benchTarget: bench?.target, url: imageUrl(plan.node), say, progress });
        show(r.ok, r.text);
      } finally {
        busy = false;
        go.disabled = false;
      }
    });

    const picker = h('select', { id: 'flash-node', 'aria-label': 'Board to flash' },
      ...nodes.map((b) => h('option', { value: b.node, selected: b.node === picked }, `${b.node} (${b.target ?? 'no target'})${b.ok ? '' : ' - not ready'}`)));
    picker.addEventListener('change', () => {
      picked = picker.value;
      root.replaceWith(...panel(data));
    });

    root = h('div', { class: 'flasher' },
      problem ? h('p', { class: 'caution' }, problem) : null,
      h('p', { class: 'note' }, 'Flash a node from this browser. The bench is flashed with idf.py: the backend holds its port.'),
      nodes.length
        ? h('div', { class: 'bar' }, h('label', { for: 'flash-node' }, 'Board'), picker, go)
        : h('p', { class: 'empty' }, 'slop.toml lists no node to flash.'),
      plan ? facts(plan) : null,
      bench ? h('p', { class: 'note' }, `bench (${bench.target ?? 'no target'}): ${bench.reason}`) : null,
      h('div', { class: 'bar' }, bar, pct),
      verdict,
      log,
    );
    return [root];
  }

  return { panel, get busy() { return busy; } };
}

function facts(plan) {
  if (!plan.ok) return h('div', { class: 'card' }, h('p', { class: 'caution' }, plan.reason));
  const img = plan.image;
  return h('div', { class: 'card ok' }, h('dl', { class: 'facts' },
    h('dt', {}, 'Target'), h('dd', {}, plan.target),
    h('dt', {}, 'Image'), h('dd', {}, `out/${plan.node}/${img.file}`),
    h('dt', {}, 'Offset'), h('dd', {}, `0x${img.offset.toString(16)}`),
    h('dt', {}, 'Size'), h('dd', {}, `${img.size} bytes`),
    h('dt', {}, 'MD5'), h('dd', {}, h('code', {}, img.md5)),
    plan.idf_version ? [h('dt', {}, 'ESP-IDF'), h('dd', {}, plan.idf_version)] : null,
  ));
}

/** Connect, check the chip, write, read the MD5 back. Returns { ok, text }. Always closes the port. */
async function flash({ plan, benchTarget, url, say, progress }) {
  let transport = null;
  let written = false;
  try {
    const { ESPLoader, Transport } = await import('/vendor/esptool.js');
    say('Pick the port of the board in the browser dialog.');
    const port = await navigator.serial.requestPort();
    transport = new Transport(port, false);
    const terminal = { clean() {}, writeLine: (s) => say(s), write: () => {} };
    const loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal, debugLogging: false });
    say('Connecting. This resets the board.');
    await loader.main();
    const chip = loader.chip.CHIP_NAME;
    const mac = await loader.chip.readMac(loader);
    const c = checkChip(plan.target, chip);
    say(`Board ${chip}, MAC ${mac}. ${c.reason}`);
    if (!c.ok) return { ok: false, text: `Not flashed. ${c.reason}` };
    if (looksLikeBench(plan, { target: benchTarget }) &&
      !globalThis.confirm(`The bench may be the same chip (${chip}). Is the board with MAC ${mac} the ${plan.node}, not the bench?`)) {
      return { ok: false, text: 'Not flashed. Pick the port of the right board.' };
    }
    say(`Downloading ${plan.image.file}.`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`the image download failed: ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    if (data.length !== plan.image.size) throw new Error(`the image has ${data.length} bytes, the manifest says ${plan.image.size}`);
    const sha = checkSha256(toHex(await crypto.subtle.digest('SHA-256', data)), plan.image.sha256);
    say(sha.reason);
    if (!sha.ok) return { ok: false, text: `Not flashed. ${sha.reason}` };
    say(`Writing ${data.length} bytes at 0x${plan.image.offset.toString(16)}.`);
    await loader.writeFlash({
      fileArray: [{ data, address: plan.image.offset }],
      flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
      reportProgress: (_i, w, total) => progress(percent(w, total)),
    });
    written = true;
    progress(100);
    say('Reading the MD5 of the flash back.');
    const md5 = checkMd5(await loader.flashMd5sum(plan.image.offset, plan.image.size), plan.image.md5);
    say(md5.reason);
    if (!md5.ok) return { ok: false, text: `FAIL. ${md5.reason}` };
    try {
      await loader.after('hard_reset');
      say('Board reset. It runs the new image.');
    } catch (err) {
      say(`The reset failed (${err.message}). Press the reset button of the board.`);
    }
    return { ok: true, text: `PASS. ${plan.node} flashed. ${md5.reason}` };
  } catch (err) {
    const text = err?.name === 'NotFoundError' ? 'No port picked.' : err.message;
    say(`Stopped: ${text}`);
    return { ok: false, text: `${written ? 'FAIL after the write' : 'Not flashed'}. ${text}` };
  } finally {
    try {
      await transport?.disconnect();
    } catch {
      // the port is already closed
    }
  }
}
