// Sends bench commands to a running backend, one after the other, and prints each reply.
//
//   node app/scripts/bench-cmd.mjs "<launch link>" '{"cmd":"fault","kind":"drop","on":true}' '{"cmd":"clear"}'
//   node app/scripts/bench-cmd.mjs --jar cookies.txt http://127.0.0.1:5173 '{"cmd":"clear"}'
//
// The launch link works one time. To share one session with curl (for /api/bench/stream), trade the
// link with `curl -c cookies.txt "<launch link>"` and pass that jar with --jar.
// It does not start the backend and opens no serial port: the backend owns the bench port.
// It exits 1 when any command is refused or gets no ack.
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';

const args = process.argv.slice(2);
let cookie;
let base;
if (args[0] === '--jar') {
  const jar = readFileSync(args[1], 'utf8');
  const row = jar.split('\n').find((l) => l.includes('slop_session'));
  const cols = row?.split('\t') ?? [];
  if (cols.length < 7) throw new Error(`no slop_session cookie in ${args[1]}`);
  cookie = `${cols[5]}=${cols[6].trim()}`;
  base = new URL(args[2]);
  args.splice(0, 3);
} else {
  if (!args[0]) {
    console.error('usage: node app/scripts/bench-cmd.mjs "<launch link>" \'<command json>\' ...');
    process.exit(2);
  }
  const res = await fetch(args[0], { redirect: 'manual' });
  cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (res.status !== 303 || !cookie) {
    console.error(`the launch link answered ${res.status}: it works one time. Press Enter in the backend for a new one`);
    process.exit(1);
  }
  base = new URL(args[0]);
  args.shift();
}
const cmds = args.map((a) => JSON.parse(a));
const ws = new WebSocket(`ws://${base.host}/ws`, { headers: { cookie } });
let failed = false;
let req = 0;
const next = () => {
  if (req === cmds.length) {
    ws.close();
    process.exitCode = failed ? 1 : 0;
    return;
  }
  req += 1;
  console.log(`> ${JSON.stringify(cmds[req - 1])}`);
  ws.send(JSON.stringify({ type: 'bench_cmd', cmd: cmds[req - 1], req }));
};
ws.on('open', next);
ws.on('message', (data) => {
  const m = JSON.parse(data.toString());
  if (m.req !== req) return; // bench lines and other events
  console.log(`< ${JSON.stringify(m)}`);
  if (m.type === 'error') failed = true;
  next();
});
ws.on('error', (err) => {
  console.error(err.message);
  process.exit(1);
});
