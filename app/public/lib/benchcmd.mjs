// The one check of a bench command (AGENTS.md, "Bench serial log"). The page imports it before it sends
// a `bench_cmd` message, and the backend imports the same file before it writes `@C` to the bench. So a
// bad command fails the same way, with the same message, in both. Pure: no DOM, no Node API.
//
// The rules follow the bench firmware (firmware/bench/main/faults.c, bench_proto.c), so the page refuses
// what the bench would ack with ok:false:
// - fault kinds: node_down, stuck_pump, drop, delay, dup, reorder, power.
// - node_down and power need a node. stuck_pump takes none: one pump, one relay.
// - power works only on the tank and the cistern: only they have a 5 V feed relay.
// - relay channels 1 and 2 feed the tank and the cistern. Only the power fault drives them.
// - plant levels are permille, 0 to 1000.

export const FAULT_KINDS = ['node_down', 'stuck_pump', 'drop', 'delay', 'dup', 'reorder', 'power'];
export const COMMANDS = ['fault', 'relay', 'plant', 'clear'];
export const NODES = ['tank', 'cistern', 'controller'];
export const NEEDS_NODE = ['node_down', 'power'];
export const POWERED_NODES = ['tank', 'cistern'];
export const FEED_RELAYS = [1, 2];
export const PLANT_MAX = 1000;

const show = (v) => (v === undefined ? 'nothing' : JSON.stringify(v));

function refuse(reason) {
  const err = new Error(`bench command refused: ${reason}`);
  err.code = 'BENCH_CMD';
  return err;
}

const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/**
 * Returns the command to send, with only the fields the bench reads and without an `id` (the backend
 * gives it). Throws an Error whose message starts with "bench command refused: ".
 */
export function validateCommand(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw refuse('a command is a JSON object');
  if (!COMMANDS.includes(c.cmd)) throw refuse(`cmd must be one of ${COMMANDS.join(', ')}, got ${show(c.cmd)}`);
  switch (c.cmd) {
    case 'clear':
      return { cmd: 'clear' };
    case 'plant':
      for (const k of ['tank', 'cistern']) {
        if (!whole(c[k], 0, PLANT_MAX)) throw refuse(`${k} must be a whole number from 0 to ${PLANT_MAX}, got ${show(c[k])}`);
      }
      return { cmd: 'plant', tank: c.tank, cistern: c.cistern };
    case 'relay':
      if (!whole(c.ch, 1, 8)) throw refuse(`ch must be a whole number from 1 to 8, got ${show(c.ch)}`);
      if (FEED_RELAYS.includes(c.ch)) throw refuse(`relay ${c.ch} feeds a node: use the power fault`);
      if (typeof c.on !== 'boolean') throw refuse(`on must be true or false, got ${show(c.on)}`);
      return { cmd: 'relay', ch: c.ch, on: c.on };
    default: {
      if (!FAULT_KINDS.includes(c.kind)) throw refuse(`fault kind must be one of ${FAULT_KINDS.join(', ')}, got ${show(c.kind)}`);
      if (typeof c.on !== 'boolean') throw refuse(`on must be true or false, got ${show(c.on)}`);
      const node = c.node === '' || c.node === null ? undefined : c.node;
      if (node !== undefined && !NODES.includes(node)) throw refuse(`node must be one of ${NODES.join(', ')}, got ${show(node)}`);
      if (c.kind === 'stuck_pump' && node !== undefined) throw refuse('stuck_pump takes no node');
      if (NEEDS_NODE.includes(c.kind) && node === undefined) throw refuse(`${c.kind} needs a node`);
      if (c.kind === 'power' && !POWERED_NODES.includes(node)) throw refuse(`power needs the tank or the cistern, got ${show(node)}`);
      return node === undefined ? { cmd: 'fault', kind: c.kind, on: c.on } : { cmd: 'fault', kind: c.kind, node, on: c.on };
    }
  }
}

/**
 * Why the bench may ack a valid command ok:false, or ''. Relay 3 drives the pump: the plant sets it
 * every tick, so a manual write holds only while stuck_pump is on. The check still accepts it.
 */
export function refusalHint(c) {
  if (c?.cmd === 'relay' && c.ch === 3) return 'ch3 is only manual while stuck_pump is on';
  return '';
}

/** The same check as a value: { ok: true, cmd } or { ok: false, error }. */
export function checkCommand(c) {
  try {
    return { ok: true, cmd: validateCommand(c) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
