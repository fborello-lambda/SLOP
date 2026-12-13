// The Report stage (#44): check the signed report of a node against its board. The rules live in
// lib/report.mjs. This file draws them and drives the board with esptool-js. A person picks the port.
// Reading the board resets it. The page never writes to the flash.
import { h } from './dom.js';
import { checkChip, webSerialProblem } from '../lib/flash.mjs';
import {
  COLOR_TEXT, PARTITION_TABLE_OFFSET, PARTITION_TABLE_SIZE,
  bootSlot, checkSignature, judge, layout, parseOtaEntry, parsePartitionTable, parseReport,
} from '../lib/report.mjs';

const STATE_TEXT = { ok: 'ok', bad: 'FAILED', unknown: 'not checked' };

/**
 * One checker for the page. `panel(data)` returns the stage content. While a board is read it returns the
 * same element, so a refresh of the page does not cut the read or lose its log.
 * `fetchNode(node)` returns { report, publicKey } from the backend.
 */
export function createReporter({ fetchNode }) {
  let root = null;
  let busy = false;
  let picked = null;

  function panel(data) {
    if (busy && root) return [root];
    const problem = webSerialProblem(globalThis.navigator);
    const nodes = data?.nodes ?? [];
    if (!nodes.some((n) => n.node === picked)) picked = (nodes.find((n) => n.report) ?? nodes[0])?.node ?? null;
    const node = nodes.find((n) => n.node === picked);

    const log = h('ol', { class: 'flash-log', 'aria-live': 'polite' });
    const verdict = h('p', { class: 'flash-verdict', role: 'status' });
    const checks = h('ul', { class: 'report-checks' });
    const say = (text) => log.append(h('li', {}, text));
    const reset = () => {
      log.replaceChildren();
      checks.replaceChildren();
      verdict.textContent = '';
      verdict.className = 'flash-verdict';
    };
    const draw = (result) => {
      checks.replaceChildren(...result.checks.map((c) => h('li', { class: c.state }, h('span', { class: 'state' }, STATE_TEXT[c.state]), ` ${c.text}`)));
      verdict.className = `flash-verdict ${result.color === 'green' ? 'ok' : result.color === 'red' ? 'bad' : 'unverified'}`;
      verdict.textContent = COLOR_TEXT[result.color];
    };

    const run = (withBoard) => async () => {
      busy = true;
      sig.disabled = true;
      go.disabled = true;
      picker.disabled = true;
      reset();
      try {
        const result = await checkNode({ node, fetchNode, withBoard, say });
        // The verdict names its node, so it can never be read as the verdict of another one.
        say(`Checked node ${node.node}.`);
        draw(result);
        verdict.textContent = `${node.node}: ${verdict.textContent}`;
      } catch (err) {
        say(`Stopped: ${err?.name === 'NotFoundError' ? 'No port picked.' : err.message}`);
        verdict.className = 'flash-verdict unverified';
        verdict.textContent = `UNVERIFIED. ${err?.name === 'NotFoundError' ? 'No port picked.' : err.message}`;
      } finally {
        busy = false;
        picker.disabled = false;
        sig.disabled = !node?.report;
        go.disabled = Boolean(problem) || !node?.report;
      }
    };
    const sig = h('button', { type: 'button', disabled: !node?.report }, 'Check the signature');
    const go = h('button', { type: 'button', disabled: Boolean(problem) || !node?.report }, 'Connect and check the board');
    sig.addEventListener('click', run(false));
    go.addEventListener('click', run(true));

    // The select is built before the buttons use it. It is locked while a board is read.
    const picker = h('select', { id: 'report-node', 'aria-label': 'Node to check' },
      ...nodes.map((n) => h('option', { value: n.node, selected: n.node === picked }, `${n.node} (${n.target ?? 'no target'})${n.report ? '' : ' - no report'}`)));
    picker.addEventListener('change', () => {
      picked = picker.value;
      root.replaceWith(...panel(data));
    });

    root = h('div', { class: 'flasher' },
      problem ? h('p', { class: 'caution' }, problem) : null,
      h('p', { class: 'note' }, 'A report is green only when its signature is valid and the board runs the firmware that it tested. Connecting resets the board and the page writes nothing to the flash. A reset can make the bootloader roll back an app that never marked itself valid. The key comes from this machine, so this proves that the report and the firmware were not changed since signing here. It proves nothing about who signed.'),
      nodes.length
        ? h('div', { class: 'bar' }, h('label', { for: 'report-node' }, 'Node'), picker, sig, go)
        : h('p', { class: 'empty' }, 'slop.toml lists no node.'),
      node && !node.report ? h('p', { class: 'caution' }, `No report for ${node.node}. Run slop report sign --node ${node.node}.`) : null,
      verdict,
      checks,
      log,
    );
    return [root];
  }

  return { panel, get busy() { return busy; } };
}

/** The signature, then (with a board) the chip, the booting slot and its MD5. Returns the verdict of `judge`. */
export async function checkNode({
  node, fetchNode, withBoard, say,
  // The browser pieces, so a test can give a board that is not there.
  esptool = () => import('/vendor/esptool.js'),
  serial = () => navigator.serial,
}) {
  const got = await fetchNode(node.node);
  if (!got.report) throw new Error(`No report for ${node.node}.`);
  const parsed = parseReport(got.report);
  if (!parsed.ok) throw new Error(parsed.reason);
  const signature = await checkSignature(parsed, got.publicKey);
  say(signature.reason);
  if (!withBoard) return judge({ report: parsed.payload, signature, board: null, node: node.node });

  let transport = null;
  let loader = null;
  let reset = false;
  try {
    const { ESPLoader, Transport } = await esptool();
    say('Pick the port of the board in the browser dialog.');
    const port = await serial().requestPort();
    transport = new Transport(port, false);
    const terminal = { clean() {}, writeLine: (s) => say(s), write: () => {} };
    loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal, debugLogging: false });
    say('Connecting. This resets the board.');
    await loader.main();
    const chip = loader.chip.CHIP_NAME;
    const mac = await loader.chip.readMac(loader);
    say(`Board ${chip}, MAC ${mac}.`);
    const wrongChip = checkChip(node.target, chip);
    const board = { chip, mac };
    if (!wrongChip.ok) {
      board.chipProblem = wrongChip.reason;
      say(wrongChip.reason);
    }

    say('Reading the partition table.');
    const table = parsePartitionTable(await loader.readFlash(PARTITION_TABLE_OFFSET, PARTITION_TABLE_SIZE));
    if (!table.ok) {
      board.slot = null;
      board.slotReason = table.reason;
    } else {
      const { otadata } = layout(table.partitions);
      let entries = [];
      if (otadata) {
        say(`Reading otadata at 0x${otadata.offset.toString(16)}.`);
        for (const at of [otadata.offset, otadata.offset + 0x1000]) entries.push(parseOtaEntry(await loader.readFlash(at, 32)));
      } else {
        say('The table has no otadata partition.');
      }
      const boot = bootSlot(table.partitions, entries);
      if (!boot.ok) {
        board.slot = null;
        board.slotReason = boot.reason;
      } else {
        board.slot = boot.slot;
        board.notes = boot.notes;
        board.pending = boot.pending;
        say(`${boot.slot.name} at 0x${boot.slot.offset.toString(16)} boots.`);
        if (boot.slot.size >= parsed.payload.firmware_size) {
          say(`Hashing ${parsed.payload.firmware_size} bytes. The flasher stub computes the MD5, not the app.`);
          board.md5 = await loader.flashMd5sum(boot.slot.offset, parsed.payload.firmware_size);
          say(`MD5 ${board.md5}.`);
        }
      }
    }
    try {
      await loader.after('hard_reset');
      reset = true;
      say('Board reset. It runs its app again.');
    } catch (err) {
      say(`The reset failed (${err.message}). Press the reset button of the board.`);
    }
    return judge({ report: parsed.payload, signature, board, node: node.node });
  } finally {
    // A failed read leaves the board in the flasher stub. Give it back to its app.
    if (loader && !reset) await loader.after('hard_reset').catch(() => {});
    try {
      await transport?.disconnect();
    } catch {
      // the port is already closed
    }
  }
}
