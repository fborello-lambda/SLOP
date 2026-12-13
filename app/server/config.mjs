// Backend configuration: the environment, the slop binary and the MCP config that runs `slop mcp`.
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 5173;
// One agent turn may run a long firmware build.
export const TURN_TIMEOUT_MS = 30 * 60 * 1000;

function wholeNumber(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined) return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= min && n <= max)) throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  return n;
}

export function readConfig({ env = process.env, root }) {
  return {
    root,
    host: env.HOST || DEFAULT_HOST,
    port: wholeNumber(env, 'PORT', DEFAULT_PORT, 0, 65535),
    agent: env.SLOP_AGENT || 'claude',
    agentBin: env.SLOP_AGENT_BIN || null,
    agentModel: env.SLOP_AGENT_MODEL || null,
    slopBin: env.SLOP_BIN || null,
    publicDir: join(root, 'app/public'),
    turnTimeoutMs: wholeNumber(env, 'SLOP_TURN_TIMEOUT_MS', TURN_TIMEOUT_MS, 1000, 24 * 60 * 60 * 1000),
  };
}

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// The built slop binary: SLOP_BIN, then the cargo target folders, then PATH.
// It never falls back to `cargo run`: a build inside an agent turn hides errors and takes minutes.
export function findSlopBin({ root, env = process.env }) {
  if (env.SLOP_BIN) {
    const given = isAbsolute(env.SLOP_BIN) ? env.SLOP_BIN : resolve(root, env.SLOP_BIN);
    if (isExecutable(given)) return given;
    throw new Error(`SLOP_BIN is "${env.SLOP_BIN}", but no program is there`);
  }
  const exe = process.platform === 'win32' ? 'slop.exe' : 'slop';
  const places = [join(root, 'target/debug', exe), join(root, 'target/release', exe)];
  // An empty or relative PATH entry means the current folder. Skip it.
  for (const dir of (env.PATH ?? '').split(delimiter)) if (isAbsolute(dir)) places.push(join(dir, exe));
  const found = places.find(isExecutable);
  if (found) return found;
  throw new Error('slop binary not found: run `cargo build -p slop`, or set SLOP_BIN to a built slop');
}

export function mcpConfig({ root, slopBin }) {
  if (!slopBin) throw new Error('mcpConfig needs the path of a built slop binary');
  return { mcpServers: { slop: { type: 'stdio', command: slopBin, args: ['--config', join(root, 'slop.toml'), 'mcp'] } } };
}
