import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { checkCommand, refusalHint, validateCommand } from '../public/lib/benchcmd.mjs';
import { parseBenchLine, eventNodes, describeEvent } from '../public/lib/benchlog.mjs';
import { createBenchLink } from '../server/bench/link.mjs';
import { createBenchService } from '../server/bench/service.mjs';
import { createHub } from '../server/hub.mjs';

const GOOD = [
  [{ cmd: 'clear' }, { cmd: 'clear' }],
  [{ cmd: 'fault', kind: 'drop', on: true }, { cmd: 'fault', kind: 'drop', on: true }],
  [{ cmd: 'fault', kind: 'delay', node: 'tank', on: false }, { cmd: 'fault', kind: 'delay', node: 'tank', on: false }],
  [{ cmd: 'fault', kind: 'node_down', node: 'controller', on: true }, { cmd: 'fault', kind: 'node_down', node: 'controller', on: true }],
  [{ cmd: 'fault', kind: 'stuck_pump', on: true }, { cmd: 'fault', kind: 'stuck_pump', on: true }],
  [{ cmd: 'fault', kind: 'power', node: 'cistern', on: true }, { cmd: 'fault', kind: 'power', node: 'cistern', on: true }],
  [{ cmd: 'relay', ch: 3, on: true, extra: 1 }, { cmd: 'relay', ch: 3, on: true }],
  [{ cmd: 'plant', tank: 0, cistern: 1000 }, { cmd: 'plant', tank: 0, cistern: 1000 }],
];

const BAD = [
  [null, /a command is a JSON object/],
  [{ cmd: 'reboot' }, /cmd must be one of fault, relay, plant, clear, got "reboot"/],
  [{ cmd: 'fault', kind: 'explode', on: true }, /fault kind must be one of node_down, stuck_pump, drop, delay, dup, reorder, power, got "explode"/],
  [{ cmd: 'fault', kind: 'drop', on: 'yes' }, /on must be true or false/],
  [{ cmd: 'fault', kind: 'drop', node: 'pump', on: true }, /node must be one of tank, cistern, controller/],
  [{ cmd: 'fault', kind: 'node_down', on: true }, /node_down needs a node/],
  [{ cmd: 'fault', kind: 'stuck_pump', node: 'tank', on: true }, /stuck_pump takes no node/],
  [{ cmd: 'fault', kind: 'power', node: 'controller', on: true }, /power needs the tank or the cistern/],
  [{ cmd: 'relay', ch: 1, on: true }, /relay 1 feeds a node: use the power fault/],
  [{ cmd: 'relay', ch: 9, on: true }, /ch must be a whole number from 1 to 8/],
  [{ cmd: 'plant', tank: 1001, cistern: 0 }, /tank must be a whole number from 0 to 1000/],
];

test('the command check passes the bench commands and keeps only their fields', () => {
  for (const [given, want] of GOOD) assert.deepEqual(validateCommand(given), want);
});

test('the command check refuses a bad command with one clear message', () => {
  for (const [given, re] of BAD) {
    assert.throws(() => validateCommand(given), (err) => err.message.startsWith('bench command refused: ') && re.test(err.message));
    const r = checkCommand(given);
    assert.equal(r.ok, false);
    assert.match(r.error, re);
  }
});

test('the backend refuses a bad command with the same message as the page', async () => {
  const hub = createHub();
  const replies = [];
  const svc = createBenchService({ hub, path: null, open: () => assert.fail('no port without a path'), log: { log() {}, error() {} } });
  const client = hub.connect({ send: (d) => replies.push(JSON.parse(d)) });
  for (const [given] of BAD) {
    replies.length = 0;
    await client.message(JSON.stringify({ type: 'bench_cmd', cmd: given, req: 1 }));
    assert.equal(replies[0].type, 'error');
    assert.equal(replies[0].message, checkCommand(given).error, 'same text in the backend and the page');
  }
  // A good command with no bench fails only because the bench is off.
  replies.length = 0;
  await client.message(JSON.stringify({ type: 'bench_cmd', cmd: { cmd: 'clear' }, req: 2 }));
  assert.match(replies[0].message, /the bench is not connected: no bench port/);
  assert.deepEqual(hub.readStatus().bench, { state: 'off', path: null, reason: 'no bench port: set SLOP_BENCH_PORT' });
  await svc.close();
});

test('@L lines become events, every other line stays text', () => {
  const ev = parseBenchLine('@L {"t":1234,"ev":"msg","src":"tank","dst":"controller","type":"LEVEL","seq":7,"val":420,"act":"fwd"}\r');
  assert.equal(ev.kind, 'event');
  assert.equal(ev.ev.val, 420);
  assert.deepEqual(eventNodes(ev.ev), ['tank', 'controller']);
  assert.match(describeEvent(ev.ev).text, /LEVEL 420 ‰ seq 7 fwd/);
  for (const line of ['I (123) bench: hello', '@L {"t":1,"ev":', '@L [1,2]', '@L {"ev":"plant"}', '@C {"id":1,"cmd":"clear"}', '']) {
    assert.equal(parseBenchLine(line).kind, 'text', line);
  }
  const fault = parseBenchLine('@L {"t":1450,"ev":"fault","kind":"power","node":"tank","on":true}').ev;
  assert.deepEqual(eventNodes(fault), ['tank']);
  assert.equal(describeEvent(fault).text, 'power tank on');
  assert.deepEqual(eventNodes({ t: 1, ev: 'plant' }), ['bench']);
  assert.equal(describeEvent({ t: 1, ev: 'ack', id: 3, ok: false }).cls, 'ack bad');
});

function rig(opts = {}) {
  const fromBench = new PassThrough();
  const toBench = new PassThrough();
  const written = [];
  toBench.on('data', (d) => written.push(...d.toString().split('\n').filter(Boolean)));
  const lines = [];
  const link = createBenchLink({ readable: fromBench, writable: toBench, onLine: (l) => lines.push(l), ...opts });
  const tick = () => new Promise((r) => setImmediate(r));
  const ack = (id, ok = true) => fromBench.write(`@L {"t":5,"ev":"ack","id":${id},"ok":${ok}}\n`);
  return { fromBench, written, lines, link, tick, ack };
}

test('the link gives ids, sends one command at a time and matches each ack by id', async () => {
  const r = rig({ firstId: 7 });
  const a = r.link.send({ cmd: 'fault', kind: 'drop', on: true });
  const b = r.link.send({ cmd: 'clear' });
  await r.tick();
  assert.deepEqual(r.written, ['@C {"id":7,"cmd":"fault","kind":"drop","on":true}'], 'the second command waits');
  r.ack(99); // someone else's ack
  r.fromBench.write('I (1) free text\n@L {"t":4,"ev":"plant","tank":1,"cistern":2,"pump":false}\n');
  r.ack(7);
  const got = await a;
  assert.equal(got.id, 7);
  assert.equal(got.ack.ok, true);
  await r.tick();
  assert.equal(r.written[1], '@C {"id":8,"cmd":"clear"}');
  r.ack(8, false);
  await assert.rejects(b, /the bench refused command 8/);
  assert.deepEqual(r.lines.map((l) => l.kind), ['event', 'text', 'event', 'event', 'event']);
  r.link.close();
});

test('a command with no ack in time fails, and the next one goes out', async () => {
  const r = rig({ ackTimeoutMs: 30 });
  const a = r.link.send({ cmd: 'clear' });
  const b = r.link.send({ cmd: 'clear' });
  await assert.rejects(a, /no ack for command 1 within 30 ms/);
  await r.tick();
  assert.equal(r.written.length, 2);
  r.ack(1); // late ack of the first command: ignored
  r.ack(2);
  assert.equal((await b).id, 2);
  r.link.close();
});

test('the link refuses a bad command before it writes anything, and fails all on close', async () => {
  const r = rig();
  await assert.rejects(r.link.send({ cmd: 'fault', kind: 'explode', on: true }), { message: checkCommand({ cmd: 'fault', kind: 'explode', on: true }).error });
  assert.deepEqual(r.written, []);
  const a = r.link.send({ cmd: 'clear' });
  r.fromBench.end();
  await assert.rejects(a, /the bench port closed/);
  await assert.rejects(r.link.send({ cmd: 'clear' }), /closed/);
});

test('the service streams bench lines to the browsers and keeps the newest', async () => {
  const hub = createHub();
  const fromBench = new PassThrough();
  const toBench = new PassThrough();
  const port = Object.assign(fromBench, { isOpen: false });
  port.write = (s) => toBench.write(s);
  const svc = createBenchService({ hub, path: '/dev/fake', open: async () => port, keep: 2, log: { log() {}, error() {} } });
  await svc.start();
  assert.equal(hub.readStatus().bench.state, 'on');
  const seen = [];
  hub.connect({ send: (d) => seen.push(JSON.parse(d)) });
  fromBench.push('@L {"t":1,"ev":"plant","tank":1,"cistern":2,"pump":false}\nboot text\n@L {"t":2,"ev":"relay","ch":3,"on":true}\n');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen.map((m) => m.type), ['bench', 'bench', 'bench']);
  assert.deepEqual(svc.recent().map((l) => l.kind), ['text', 'event'], 'keeps only the newest 2');
  await svc.close();
});

test('a refused relay 3 command says it is manual only during stuck_pump', async () => {
  assert.equal(refusalHint({ cmd: 'relay', ch: 3, on: true }), 'ch3 is only manual while stuck_pump is on');
  assert.equal(refusalHint({ cmd: 'relay', ch: 4, on: true }), '');
  assert.equal(checkCommand({ cmd: 'relay', ch: 3, on: true }).ok, true, 'still valid: it works during stuck_pump');
  const r = rig();
  const a = r.link.send({ cmd: 'relay', ch: 3, on: true });
  await r.tick();
  r.ack(1, false);
  await assert.rejects(a, /the bench refused command 1: .*\(ch3 is only manual while stuck_pump is on\)/);
  r.link.close();
});

test('the service reopens the port after it closes or fails to open, until close()', async () => {
  const hub = createHub();
  const ports = [];
  let fails = 1;
  const open = async () => {
    if (fails-- > 0) throw new Error('ENOENT');
    const p = Object.assign(new PassThrough(), { isOpen: true });
    p.close = (cb) => { p.isOpen = false; cb?.(); };
    ports.push(p);
    return p;
  };
  const svc = createBenchService({ hub, path: '/dev/fake', open, retryMs: 10, log: { log() {}, error() {} } });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await svc.start();
  assert.equal(hub.readStatus().bench.state, 'reconnecting');
  assert.match(hub.readStatus().bench.reason, /could not open \/dev\/fake: ENOENT/);
  await wait(40);
  assert.equal(hub.readStatus().bench.state, 'on');
  ports[0].end(); // unplug
  await wait(5);
  assert.equal(hub.readStatus().bench.state, 'reconnecting');
  await wait(40);
  assert.equal(hub.readStatus().bench.state, 'on');
  assert.equal(ports.length, 2);
  assert.ok(svc.recent().some((l) => l.kind === 'link' && l.state === 'reconnecting'), 'the page hears it');
  await svc.close();
  await wait(40);
  assert.equal(ports.length, 2, 'no retry after close');
});
