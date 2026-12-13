// The live bench log and the fault buttons of the LARP stage. It keeps its own element and state, so a
// redraw of the panel keeps the log, the filter and the scroll lock.
// - Every `@L` line shows with its bench time, its trace step, the boards and a colour per event.
//   The step slot stays empty until a LARP run gives the line a step: the page never invents one.
// - Free ESP-IDF text is dimmed, and hidden unless "Show text" is on.
// - A command is checked with the same module as the backend, so a bad one fails with the same message.
import { h } from './dom.js';
import { checkCommand, FAULT_KINDS, NEEDS_NODE, POWERED_NODES } from '../lib/benchcmd.mjs';
import { describeEvent, eventNodes, pushCapped } from '../lib/benchlog.mjs';

const KEEP = 1000;
const NODE_FILTERS = ['all', 'bench', 'controller', 'tank', 'cistern'];

export function createBenchView({ send, load }) {
  const lines = [];
  const held = []; // lines that came while paused
  const st = { node: 'all', paused: false, text: false, note: null, loaded: false, state: null };
  const list = h('ol', { class: 'bench-log', 'aria-live': 'off' });
  const status = h('p', { class: 'bench-status' });
  const note = h('p', { class: 'bench-note', role: 'status' });
  const pauseBtn = h('button', { type: 'button', onclick: () => setPaused(!st.paused) }, 'Pause');
  let nodePick;

  const shows = (line) => {
    if (line.kind === 'text' || line.kind === 'sent' || line.kind === 'link') return st.text || line.kind !== 'text';
    return st.node === 'all' || eventNodes(line.ev).includes(st.node);
  };

  function row(line) {
    if (line.kind !== 'event') {
      return h('li', { class: `bench-row ${line.kind}` }, h('span', { class: 't' }), h('span', { class: 'step' }), h('span', { class: 'who' }, line.kind === 'sent' ? 'server' : ''), h('span', { class: 'what' }, line.text));
    }
    const r = describeEvent(line.ev);
    return h('li', { class: `bench-row ev-${r.cls.split(' ').join(' ev-')}` },
      h('span', { class: 't' }, `${(r.t / 1000).toFixed(1)} s`),
      h('span', { class: 'step', title: 'trace step' }, line.step ?? ''),
      h('span', { class: 'who' }, r.who),
      h('span', { class: 'what' }, h('b', {}, r.ev), ' ', r.text));
  }

  function draw() {
    list.replaceChildren(...lines.filter(shows).map(row));
    if (!st.paused) list.scrollTop = list.scrollHeight;
  }

  function setPaused(p) {
    st.paused = p;
    pauseBtn.textContent = p ? `Resume (${held.length} new)` : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(p));
    if (!p) {
      for (const l of held.splice(0)) pushCapped(lines, l, KEEP);
      draw();
    }
  }

  function drawStatus(s) {
    status.textContent = !s ? 'The backend has no bench part.' : s.state === 'on' ? `Bench on ${s.path}.` : s.state === 'reconnecting' ? `Bench reconnecting: ${s.reason}. The backend tries again every 3 s.` : `Bench off: ${s.reason ?? s.state}.`;
    status.className = `bench-status ${s?.state === 'on' ? 'on' : 'off'}`;
  }

  function add(line) {
    if (line.kind === 'link' && line.state) drawStatus({ ...st.state, state: line.state, reason: line.text.replace(/^bench reconnecting: /, '') });
    if (st.paused) {
      pushCapped(held, line, KEEP);
      pauseBtn.textContent = `Resume (${held.length} new)`;
      return;
    }
    pushCapped(lines, line, KEEP);
    if (!shows(line)) return;
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.append(row(line));
    while (list.children.length > KEEP) list.firstChild.remove();
    if (atEnd) list.scrollTop = list.scrollHeight;
  }

  function say(text, bad) {
    note.textContent = text;
    note.className = `bench-note${bad ? ' bad' : ''}`;
  }

  async function run(cmd) {
    const checked = checkCommand(cmd);
    if (!checked.ok) return say(checked.error, true);
    say(`sending ${JSON.stringify(checked.cmd)}`);
    try {
      const r = await send(checked.cmd);
      say(`command ${r.id} acked ok: ${r.line}`);
    } catch (err) {
      say(err.message, true);
    }
  }

  function controls() {
    nodePick = h('select', { 'aria-label': 'node for node_down and power' }, ...['tank', 'cistern', 'controller'].map((n) => h('option', { value: n }, n)));
    const faults = FAULT_KINDS.map((kind) => {
      const fault = (on) => {
        const node = NEEDS_NODE.includes(kind) ? nodePick.value : undefined;
        return run({ cmd: 'fault', kind, on, ...(node ? { node } : {}) });
      };
      const title = kind === 'power' ? `cuts the 5 V of ${POWERED_NODES.join(' or ')}` : NEEDS_NODE.includes(kind) ? 'uses the node at the left' : null;
      return h('span', { class: 'fault', title }, h('span', {}, kind), h('button', { type: 'button', onclick: () => fault(true) }, 'on'), h('button', { type: 'button', onclick: () => fault(false) }, 'off'));
    });
    const tank = h('input', { type: 'number', min: 0, max: 1000, value: 200, 'aria-label': 'tank permille' });
    const cistern = h('input', { type: 'number', min: 0, max: 1000, value: 800, 'aria-label': 'cistern permille' });
    return h('div', { class: 'bench-cmds' },
      h('label', {}, 'Node ', nodePick),
      ...faults,
      h('span', { class: 'fault' }, 'plant ', tank, cistern, h('button', { type: 'button', onclick: () => run({ cmd: 'plant', tank: Number(tank.value), cistern: Number(cistern.value) }) }, 'set')),
      h('button', { type: 'button', class: 'clear', onclick: () => run({ cmd: 'clear' }) }, 'Clear all faults'));
  }

  const filter = h('select', { 'aria-label': 'show the lines of', onchange: (e) => { st.node = e.target.value; draw(); } }, ...NODE_FILTERS.map((n) => h('option', { value: n }, n === 'all' ? 'every board' : n)));
  const textBox = h('input', { type: 'checkbox', onchange: (e) => { st.text = e.target.checked; draw(); } });
  const el = h('section', { class: 'bench' },
    h('h3', {}, 'Bench'),
    status,
    controls(),
    note,
    h('div', { class: 'bench-bar' }, h('label', {}, 'Show ', filter), pauseBtn, h('label', {}, textBox, ' Show text lines'),
      h('span', { class: 'legend' }, ...['msg', 'plant', 'relay', 'fault', 'ack'].map((k) => h('span', { class: `ev-${k}` }, k)))),
    h('div', { class: 'bench-head' }, h('span', {}, 'bench time'), h('span', {}, 'step'), h('span', {}, 'boards'), h('span', {}, 'event')),
    list);

  return {
    add,
    /** Draws the bench status from /api/status, and loads the kept lines the first time. */
    async show(benchStatus) {
      st.state = benchStatus;
      drawStatus(benchStatus);
      if (!st.loaded) {
        st.loaded = true;
        try {
          const kept = await load();
          const seen = new Set(lines.map((l) => l.n));
          lines.unshift(...kept.filter((l) => !seen.has(l.n)));
          draw();
        } catch (err) {
          st.loaded = false;
          say(`could not load the bench log: ${err.message}`, true);
        }
      }
      return [el];
    },
  };
}
