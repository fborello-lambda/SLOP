// The link to the bench over a pair of streams: the serial port in the app, plain streams in the tests.
// It splits the port into lines, gives every line to onLine as `@L` event or free text, and sends `@C`
// commands one at a time. The link gives each command its id and waits for the `ack` with that id. A
// command with no ack in time fails; the next one goes out then (AGENTS.md, "Bench serial log").
// It opens no port itself: see serial.mjs.
import { createLineSplitter } from '../lines.mjs';
import { parseBenchLine } from '../../public/lib/benchlog.mjs';
import { refusalHint, validateCommand } from '../../public/lib/benchcmd.mjs';

export const ACK_TIMEOUT_MS = 2000;
export const MAX_QUEUE = 16;

export function createBenchLink({ readable, writable, onLine = () => {}, onClose = () => {}, ackTimeoutMs = ACK_TIMEOUT_MS, maxQueue = MAX_QUEUE, firstId = 1 }) {
  let nextId = firstId;
  let pending = null; // the command on the wire, waiting for its ack
  let closed = false;
  const queue = [];

  const finish = (job, err, ack) => {
    clearTimeout(job.timer);
    if (err) job.reject(err);
    else job.resolve(ack);
  };

  const lines = createLineSplitter((line) => {
    const parsed = parseBenchLine(line);
    onLine(parsed);
    const ev = parsed.kind === 'event' ? parsed.ev : null;
    if (ev?.ev !== 'ack' || !pending || ev.id !== pending.id) return;
    const job = pending;
    pending = null;
    const hint = refusalHint(job.cmd);
    finish(job, ev.ok === true ? null : new Error(`the bench refused command ${job.id}: ${JSON.stringify(job.cmd)}${hint ? ` (${hint})` : ''}`), ev);
    pump();
  });
  readable.on('data', (d) => lines.push(d));
  readable.on('end', () => close('the bench port closed'));
  readable.on('close', () => close('the bench port closed'));

  function pump() {
    if (closed || pending || queue.length === 0) return;
    const job = queue.shift();
    job.id = nextId;
    nextId = nextId >= 0x7fffffff ? 1 : nextId + 1;
    pending = job;
    job.line = `@C ${JSON.stringify({ id: job.id, ...job.cmd })}`;
    // The timer starts when the line is written, not when it was queued.
    job.timer = setTimeout(() => {
      if (pending !== job) return;
      pending = null;
      finish(job, new Error(`no ack for command ${job.id} within ${ackTimeoutMs} ms`));
      pump();
    }, ackTimeoutMs);
    job.timer.unref?.();
    writable.write(`${job.line}\n`);
    job.onSent?.(job);
  }

  function close(reason = 'the bench link closed') {
    if (closed) return;
    closed = true;
    if (pending) finish(pending, new Error(reason));
    pending = null;
    for (const job of queue.splice(0)) finish(job, new Error(reason));
    onClose(reason);
  }

  return {
    get closed() {
      return closed;
    },
    /**
     * Checks the command with the shared validator, then sends it. Resolves with { id, line, ack } once
     * the bench acks ok, and rejects on a bad command, ok:false, no ack in time or a closed port.
     */
    send(cmd, { onSent } = {}) {
      let clean;
      try {
        clean = validateCommand(cmd);
      } catch (err) {
        return Promise.reject(err);
      }
      if (closed) return Promise.reject(new Error('the bench link is closed'));
      if (queue.length >= maxQueue) return Promise.reject(new Error(`the bench is busy: ${maxQueue} commands wait`));
      return new Promise((resolve, reject) => {
        const job = { cmd: clean, id: null, line: null, timer: null, onSent, reject };
        job.resolve = (ack) => resolve({ id: job.id, line: job.line, ack });
        queue.push(job);
        pump();
      });
    },
    close: () => close(),
  };
}
