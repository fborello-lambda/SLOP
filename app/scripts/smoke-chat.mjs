// Sends one chat message to a running backend and prints every WebSocket message until the turn ends.
//
//   node app/scripts/smoke-chat.mjs "<launch link>" "hello" [project]
//
// The launch link is the one-time link that the backend prints. Press Enter there for a new one.
// It does not start the backend. A turn of a real agent spends tokens of your account. For a run
// without an agent: SLOP_AGENT_BIN=$PWD/app/test/fixtures/fake-claude.mjs pnpm --filter app dev
import WebSocket from 'ws';

const [link, text = 'hello', project] = process.argv.slice(2);
if (!link) {
  console.error('usage: node app/scripts/smoke-chat.mjs "<launch link>" [text] [project]');
  process.exit(2);
}
const res = await fetch(link, { redirect: 'manual' });
const cookie = res.headers.get('set-cookie')?.split(';')[0];
if (res.status !== 303 || !cookie) {
  console.error(`the launch link answered ${res.status}: it works one time. Press Enter in the backend for a new one`);
  process.exit(1);
}
const url = new URL(link);
const ws = new WebSocket(`ws://${url.host}/ws`, { headers: { cookie } });
const timer = setTimeout(() => {
  console.error('no turn_end within 5 minutes');
  process.exit(1);
}, 300000);
ws.on('open', () => ws.send(JSON.stringify({ type: 'chat', text, project, req: 1 })));
ws.on('message', (data) => {
  const m = JSON.parse(data.toString());
  console.log(JSON.stringify(m));
  if (m.type === 'error' && m.req === 1) process.exit(1);
  if (m.type === 'agent' && m.event.type === 'turn_end' && (project === undefined || m.project === project)) {
    clearTimeout(timer);
    ws.close();
    process.exitCode = m.event.ok ? 0 : 1;
  }
});
ws.on('error', (err) => {
  console.error(err.message);
  process.exit(1);
});
