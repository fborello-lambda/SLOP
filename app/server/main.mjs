// Entry point: `pnpm --filter app dev`. The environment variables are in app/README.md.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { findSlopBin, readConfig } from './config.mjs';
import { createHub, notYet } from './hub.mjs';
import { startAppServer } from './http.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = readConfig({ env: process.env, root });

let slopBin = null;
try {
  slopBin = findSlopBin({ root, env: process.env });
} catch (err) {
  console.error(`${err.message}. The agent stays off until then.`);
}

const hub = createHub();
hub.status('slop', () => slopBin !== null);
// Message types of parts that are not built yet. Each part replaces its line when it lands.
for (const [type, issue] of [['chat', 37], ['cancel', 37], ['reset', 37], ['apply', 41], ['bench_cmd', 43]]) hub.handle(type, notYet(issue));

const app = await startAppServer({ hub, publicDir: cfg.publicDir, host: cfg.host, port: cfg.port });
console.log(`SLOP app on ${app.url}`);
console.log(`Open this link once: ${app.launchUrl()}`);

let prompt = null;
if (process.stdin.isTTY) {
  console.log('The link works one time and leaves a session cookie in that browser. Press Enter for a new link.');
  prompt = createInterface({ input: process.stdin });
  prompt.on('line', () => console.log(`Open this link once: ${app.launchUrl()}`));
}

let closing = false;
async function shutdown(code) {
  if (closing) return;
  closing = true;
  prompt?.close();
  await app.close();
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
