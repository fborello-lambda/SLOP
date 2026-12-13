// The hub connects the browsers to the parts of the backend. A browser sends JSON messages over the
// WebSocket. A message may carry a `req` value, and the reply echoes it. Events go to every browser.
// Each part registers its own message types with handle(), and its line of the status with status().

const MAX_REQ = 64;
const TYPE = /^[a-z][a-z0-9_]{0,31}$/;

/** A handler for a message type that an open issue will build. It fails with the issue number. */
export const notYet = (issue) => async () => {
  throw new Error(`not implemented yet: #${issue}`);
};

export function createHub() {
  const clients = new Set();
  const handlers = new Map();
  const statusParts = new Map();

  function publish(msg) {
    const data = JSON.stringify(msg);
    for (const c of clients) c.send(data);
  }

  async function receive(client, raw) {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return client.send(JSON.stringify({ type: 'error', message: 'message is not valid JSON' }));
    }
    const req = typeof m?.req === 'number' || (typeof m?.req === 'string' && m.req.length <= MAX_REQ) ? m.req : undefined;
    const reply = (body) => client.send(JSON.stringify(req === undefined ? body : { ...body, req }));
    const fn = m && typeof m === 'object' && typeof m.type === 'string' ? handlers.get(m.type) : undefined;
    if (!fn) return reply({ type: 'error', message: `unknown message type ${JSON.stringify(m?.type)}` });
    try {
      reply({ ...(await fn(m)), type: 'ok' });
    } catch (err) {
      reply({ type: 'error', message: err?.message ?? String(err) });
    }
  }

  return {
    publish,
    /** Registers the handler of one message type. It returns the fields of the `ok` reply, or throws. */
    handle(type, fn) {
      if (!TYPE.test(type)) throw new Error(`message type must match ${TYPE}, got "${type}"`);
      if (typeof fn !== 'function') throw new Error(`message type "${type}" needs a handler function`);
      handlers.set(type, fn);
    },
    /** Registers one key of the status object. `get` returns its value now. */
    status(key, get) {
      statusParts.set(key, get);
    },
    readStatus: () => Object.fromEntries([...statusParts].map(([key, get]) => [key, get()])),
    connect(client) {
      clients.add(client);
      return {
        message: (raw) => receive(client, raw),
        close: () => clients.delete(client),
      };
    },
  };
}
