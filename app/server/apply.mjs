// Apply: the user accepts files that the agent proposed in the chat. The backend writes them and then
// runs `slop check` on the project, so the user sees at once whether the spec on disk still holds.
// The check result is for the user. The agent calls its own `check` tool before it goes on.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { applyFiles, readProjectFile } from './files.mjs';

export const CHECK_TIMEOUT_MS = 15 * 60 * 1000;
const OUTPUT_TAIL = 16 * 1024;
const KILL_GRACE_MS = 2000;
// On POSIX the check leads its own process group, so a kill also reaches quint.
const GROUP = process.platform !== 'win32';

/**
 * Runs `slop check` in one project. Returns { promise, stop(reason), kill() }. The promise gives
 * { ok, code, text }: ok is true for exit code 0, false for another exit code, and null when the check
 * gave no verdict (it could not start, timed out or was stopped).
 */
export function runSlopCheck({ slopBin, dir, timeoutMs = CHECK_TIMEOUT_MS }) {
  let child = null;
  let why = null; // why the check was ended early
  let killTimer = null;
  const signal = (sig) => {
    if (!child?.pid) return;
    try {
      if (GROUP) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      // the group is already gone
    }
  };
  const stop = (reason = 'the check was stopped') => {
    if (why) return;
    why = reason;
    signal('SIGTERM');
    killTimer = setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS);
    killTimer.unref();
  };
  const promise = new Promise((resolve) => {
    let out = '';
    const done = (result) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve(result);
    };
    const timer = setTimeout(() => stop(`slop check timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    timer.unref();
    try {
      child = spawn(slopBin, ['--config', join(dir, 'slop.toml'), 'check'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], shell: false, detached: GROUP });
    } catch (err) {
      return done({ ok: null, code: null, text: `could not start slop check: ${err.message}` });
    }
    const keep = (d) => (out = (out + d).slice(-OUTPUT_TAIL));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.once('error', (err) => done({ ok: null, code: null, text: `could not start slop check: ${err.message}` }));
    child.once('close', (code, sig) => {
      if (why) return done({ ok: null, code, text: `${why}. It gave no verdict.` });
      if (code === null) return done({ ok: null, code, text: `slop check was killed by ${sig}. It gave no verdict.\n${out.trim()}`.trim() });
      done({ ok: code === 0, code, text: out.trim() });
    });
  });
  return { promise, stop, kill: () => signal('SIGKILL') };
}

/**
 * Registers the `apply` message and the /api/file route.
 * `busy(id)` is true while the agent of that project runs a turn. `check({ dir })` returns
 * { promise, stop(reason), kill() }, or is null when there is no slop binary.
 */
export function createApplyService({ hub, projects, busy = () => false, check = null, write = applyFiles }) {
  const running = new Map(); // project id -> { stop } of the check after the last apply
  const applying = new Set();
  let closed = false;
  const project = (id) => {
    const p = projects.find((x) => x.id === (id ?? projects[0].id));
    if (!p) throw Object.assign(new Error(`unknown project ${JSON.stringify(id)}, known projects: ${projects.map((x) => x.id).join(', ')}`), { status: 404 });
    return p;
  };

  function startCheck(p) {
    if (closed) return; // the app is shutting down: nothing would stop this check
    // A newer apply makes the running check stale: its files changed under it.
    running.get(p.id)?.stop('a newer Apply replaced this check');
    if (!check) {
      hub.publish({ type: 'check', project: p.id, state: 'done', ok: null, text: 'slop check did not run: the slop binary was not found. Run `cargo build -p slop` and start the app again.' });
      return;
    }
    const run = check({ dir: p.dir });
    running.set(p.id, run);
    hub.publish({ type: 'check', project: p.id, state: 'running' });
    run.promise.then((result) => {
      if (running.get(p.id) !== run) return; // a newer check reports
      running.delete(p.id);
      hub.publish({ type: 'check', project: p.id, state: 'done', ok: result.ok, code: result.code, text: result.text });
    });
  }

  hub.handle('apply', async (m) => {
    const p = project(m.project);
    if (closed) throw new Error('the app is shutting down');
    // The agent reads these files during a turn. They do not change under it.
    if (busy(p.id)) throw new Error('the agent is busy: apply the files after the turn ends');
    if (applying.has(p.id)) throw new Error('another Apply of this project is being written');
    applying.add(p.id);
    const wrote = (files) => {
      hub.publish({ type: 'files', project: p.id, files });
      startCheck(p);
    };
    let files;
    try {
      files = await write(p.dir, m.files);
    } catch (err) {
      // A write that failed halfway still changed the disk: the browsers learn it, and the check runs.
      if (Array.isArray(err.written) && err.written.length > 0) wrote(err.written);
      throw err;
    } finally {
      applying.delete(p.id);
    }
    wrote(files);
    return { files };
  });

  return {
    api: {
      // The file on disk, for the diff of a proposal.
      '/api/file': async (url) => readProjectFile(project(url.searchParams.get('project')).dir, url.searchParams.get('path') ?? ''),
    },
    async close() {
      closed = true;
      const all = [...running.values()];
      for (const run of all) run.stop('the app is shutting down');
      await Promise.all(all.map((run) => run.promise));
    },
    /** For a crash: SIGKILL every running check now, synchronously. */
    killNow() {
      closed = true;
      for (const run of running.values()) run.kill?.();
    },
  };
}
