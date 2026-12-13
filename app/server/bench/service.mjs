// The bench part of the backend. It owns the one bench serial port and opens no other port. It streams
// every line to the browsers (WebSocket `bench` messages and the SSE route /api/bench/stream), keeps the
// newest lines for a page that opens later, and answers `bench_cmd` messages through the link.
import { createBenchLink } from './link.mjs';
import { validateCommand } from '../../public/lib/benchcmd.mjs';
import { pushCapped } from '../../public/lib/benchlog.mjs';

export const KEEP_LINES = 500;

export function createBenchService({ hub, path, open, ackTimeoutMs, keep = KEEP_LINES, log = console }) {
  const recent = [];
  const streams = new Set();
  let link = null;
  let port = null;
  let state = path ? 'opening' : 'off';
  let reason = path ? null : 'no bench port: set SLOP_BENCH_PORT';
  let seq = 0;

  function emit(item) {
    const msg = { ...item, n: ++seq, at: Date.now() };
    pushCapped(recent, msg, keep);
    hub.publish({ type: 'bench', line: msg });
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of streams) res.write(data);
  }

  async function start() {
    if (!path) return;
    try {
      port = await open(path);
      port.on('error', (err) => log.error(`bench port: ${err.message}`));
      link = createBenchLink({
        readable: port,
        writable: port,
        ackTimeoutMs,
        onLine: emit,
        onClose: (why) => {
          state = 'off';
          reason = why;
          emit({ kind: 'link', text: `bench link off: ${why}` });
        },
      });
      state = 'on';
      reason = null;
      log.log(`bench link on ${path}`);
    } catch (err) {
      state = 'off';
      reason = `could not open ${path}: ${err.message}`;
      log.error(`bench link off: ${reason}`);
    }
  }

  // The check runs before the link is asked, so a bad command fails the same way with no bench.
  async function command(m) {
    const cmd = validateCommand(m.cmd);
    if (!link || link.closed) throw new Error(`the bench is not connected: ${reason ?? state}`);
    const sent = await link.send(cmd, { onSent: (job) => emit({ kind: 'sent', text: job.line }) });
    return { id: sent.id, line: sent.line, ack: sent.ack };
  }

  hub.handle('bench_cmd', command);
  hub.handle('bench_log', async () => ({ lines: recent }));
  hub.status('bench', () => ({ state, path, reason }));

  return {
    start,
    command,
    recent: () => recent.slice(),
    /** The SSE route: the kept lines first, then every new line. */
    stream(req, res) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.write(`: bench ${state}${reason ? `: ${reason}` : ''}\n\n`);
      for (const msg of recent) res.write(`data: ${JSON.stringify(msg)}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
    },
    async close() {
      for (const res of streams) res.end();
      streams.clear();
      link?.close();
      if (port?.isOpen) await new Promise((res) => port.close(() => res()));
    },
  };
}
