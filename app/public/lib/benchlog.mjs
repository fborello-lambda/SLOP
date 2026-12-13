// Bench serial log lines (AGENTS.md, "Bench serial log") for the backend and the live log of the page.
// An event line starts with "@L " and holds one JSON object with `t` and `ev`. Every other line is
// free ESP-IDF text: the parser gives it back as text, never as an event. Pure: no DOM, no Node API.

const onOff = (v) => (v ? 'on' : 'off');

/** One serial line to { kind: 'event', ev } or { kind: 'text', text }. A broken `@L` line is text. */
export function parseBenchLine(line) {
  const text = String(line ?? '').replace(/\r$/, '');
  if (text.startsWith('@L ')) {
    try {
      const ev = JSON.parse(text.slice(3));
      if (ev && typeof ev === 'object' && !Array.isArray(ev) && typeof ev.ev === 'string' && Number.isFinite(ev.t)) return { kind: 'event', ev };
    } catch {
      // a line cut by a reboot is not JSON: it stays text
    }
  }
  return { kind: 'text', text };
}

/** The boards an event is about, for the node filter. A plant tick or a relay is about the bench. */
export function eventNodes(ev) {
  if (ev.ev === 'msg') return [ev.src, ev.dst].filter((n) => typeof n === 'string');
  if (ev.ev === 'fault' && typeof ev.node === 'string') return [ev.node];
  return ['bench'];
}

/** One row of the live log. `cls` picks the colour: the event, or the message type for `msg`. */
export function describeEvent(ev) {
  const row = { t: ev.t, ev: ev.ev, cls: ev.ev, who: 'bench', text: '' };
  switch (ev.ev) {
    case 'msg': {
      row.cls = `msg ${String(ev.type ?? '').toLowerCase()}${ev.act && ev.act !== 'fwd' ? ' faulted' : ''}`;
      row.who = `${ev.src} → ${ev.dst}`;
      const v = ev.val;
      const val = ev.type === 'LEVEL' || ev.type === 'SIM' ? `${v} ‰` : ev.type === 'PUMP_CMD' || ev.type === 'PUMP_STATE' ? onOff(v === 1) : ev.type === 'STATE' ? `state ${v}` : String(v ?? '');
      row.text = `${ev.type} ${val} seq ${ev.seq} ${ev.act ?? ''}`.trim();
      break;
    }
    case 'plant':
      row.text = `tank ${ev.tank} ‰, cistern ${ev.cistern} ‰, pump ${onOff(ev.pump)}`;
      break;
    case 'relay':
      row.text = `relay ${ev.ch} ${onOff(ev.on)}`;
      break;
    case 'fault':
      row.text = `${ev.kind}${ev.node ? ` ${ev.node}` : ''} ${onOff(ev.on)}`;
      break;
    case 'ack':
      row.cls = ev.ok ? 'ack' : 'ack bad';
      row.text = `command ${ev.id} ${ev.ok ? 'ok' : 'refused'}`;
      break;
    default:
      row.text = JSON.stringify(ev);
  }
  return row;
}

/** Keeps a log at most `max` entries long, dropping the oldest. Returns the same array. */
export function pushCapped(list, item, max) {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
  return list;
}
