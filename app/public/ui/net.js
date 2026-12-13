// The WebSocket link to the backend, with backoff. The session cookie rides along by itself. The
// backend refuses a WebSocket without a session before the upgrade, and the browser reports only code
// 1006 for that. So after a close the page asks an HTTP route: a 401 there means the session is gone.
import { retryDelay, afterClose } from '../lib/connection.mjs';

export function createLink({ onMessage, onState }) {
  const pending = new Map();
  let ws = null;
  let attempt = 0;
  let opened = false;
  let req = 0;

  async function probe() {
    try {
      return (await fetch('/api/status')).status;
    } catch {
      return null;
    }
  }

  function open() {
    ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onopen = () => {
      onState({ state: 'open', reconnected: opened });
      opened = true;
      attempt = 0;
    };
    ws.onclose = async () => {
      for (const p of pending.values()) p.reject(new Error('disconnected'));
      pending.clear();
      if (afterClose(await probe()) === 'session') return onState({ state: 'session' });
      const delayMs = retryDelay(attempt++);
      onState({ state: 'retry', delayMs });
      setTimeout(open, delayMs);
    };
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if ((m.type === 'ok' || m.type === 'error') && pending.has(m.req)) {
        const p = pending.get(m.req);
        pending.delete(m.req);
        return m.type === 'ok' ? p.resolve(m) : p.reject(new Error(m.message));
      }
      onMessage(m);
    };
  }

  function request(msg) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(new Error('not connected'));
      const id = `r${++req}`;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ ...msg, req: id }));
    });
  }

  return { open, request };
}
