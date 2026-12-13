// One chat with one agent CLI. Each turn spawns the adapter's command as a child process (arg array, no
// shell), writes the message on stdin and turns each stdout line into events. One turn runs at a time.
//
// The first turn passes resume=false with a new sessionId. Later turns pass resume=true only after a
// turn has succeeded. A turn that fails before that gets a new sessionId next time, so a half-made
// conversation is never resumed.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { TURN_TIMEOUT_MS } from '../config.mjs';
import { createLineSplitter } from '../lines.mjs';
import { checkChatText } from './message.mjs';
import { createQuestions } from './questions.mjs';

export const KILL_GRACE_MS = 2000;
const MAX_STDOUT_LINE = 8 * 1024 * 1024;
const STDERR_TAIL = 4 * 1024;
// On POSIX each turn leads its own process group, so a kill also reaches what the agent started in
// that group, such as slop mcp. A tool that slop runs in a group of its own must end with slop.
const GROUP = process.platform !== 'win32';

// The agent CLI gets only these variables of the backend: what a shell needs, and what slop needs to
// run quint, cargo, ESP-IDF and the emulator. The adapter adds the prefixes of its own login. Other
// secrets stay out.
const ENV_NAMES = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TZ', 'JAVA_HOME', 'CARGO_HOME', 'RUSTUP_HOME', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'OPENOCD_SCRIPTS', 'ESP_ROM_ELF_DIR', 'QUINT', 'ESP_EMU']);
const ENV_PREFIXES = ['LC_', 'XDG_', 'IDF_', 'ESP_IDF_'];

export function agentEnv(env, prefixes = []) {
  const allowed = [...ENV_PREFIXES, ...prefixes];
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && (ENV_NAMES.has(k) || allowed.some((p) => k.startsWith(p)))) out[k] = v;
  }
  return out;
}

export function createAgentSession({
  adapter,
  cwd,
  mcpServer,
  mcpConfigPath,
  systemPromptPath,
  allowedTools,
  onEvent,
  env = {},
  turnTimeoutMs = TURN_TIMEOUT_MS,
}) {
  let sessionId = randomUUID();
  let started = false;
  // ask_user without an answer form: the question waits for the user's next message.
  const questions = createQuestions({ mcpServer });
  let current = null; // { promise, kill(reason, graceMs), signal(sig) }

  function runTurn(text) {
    let resolveTurn;
    const promise = new Promise((r) => (resolveTurn = r));
    let done = null;
    let stderr = '';
    let settled = false;
    let failure = null;
    let child = null;
    let timer = null;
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
    // The agent never ran, so the answer in this turn's message reached nobody: the questions wait again.
    const notStarted = () => {
      if (settled || child?.pid) return;
      for (const q of questions.undoAnswer()) onEvent({ type: 'question', ...q });
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      // Members of the group that ignored SIGTERM do not outlive a kill.
      if (failure) signal('SIGKILL');
      current = null;
      questions.endTurn();
      if (error) onEvent({ type: 'error', message: error });
      const ok = !error && !failure && done?.ok === true;
      if (ok) started = true;
      else if (!started) sessionId = randomUUID();
      onEvent({ type: 'turn_end', ok });
      resolveTurn({ ok });
    };
    const kill = (reason, graceMs = KILL_GRACE_MS) => {
      if (settled) return;
      if (!failure) failure = reason;
      signal('SIGTERM');
      if (killTimer) return; // a second cancel does not give the turn more time
      killTimer = setTimeout(() => signal('SIGKILL'), graceMs);
      killTimer.unref();
    };

    current = { promise, kill, signal };
    onEvent({ type: 'turn_start' });
    try {
      const { command, args, stdin } = adapter.command({ text, sessionId, resume: started, mcpServer, mcpConfigPath, systemPromptPath, allowedTools });
      const childEnv = { ...agentEnv(process.env, adapter.envPrefixes), ...env };
      child = spawn(command, args, { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: GROUP });
      const lines = createLineSplitter((line) => {
        for (const ev of adapter.parseLine(line)) {
          if (ev.type === 'done') {
            if (done) continue; // one done per turn
            done = ev;
          }
          onEvent(ev);
          const asked = questions.see(ev);
          if (asked) onEvent({ type: 'question', ...asked });
        }
      }, { maxLine: MAX_STDOUT_LINE });
      child.stdout.on('data', (d) => lines.push(d));
      child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-STDERR_TAIL)));
      child.stdin.on('error', () => {}); // the child may exit before it reads stdin
      child.stdin.end(stdin);
      timer = setTimeout(() => kill({ message: `agent turn timed out after ${turnTimeoutMs} ms` }), turnTimeoutMs);
      timer.unref();
      child.once('error', (err) => {
        notStarted();
        finish(`could not start ${command}: ${err.message}`);
      });
      child.once('close', (code, sig) => {
        lines.flush();
        if (failure) return finish(failure.message);
        if (code !== 0) {
          const why = code === null ? `was killed by ${sig}` : `exited with code ${code}`;
          return finish(`agent ${why}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
        }
        if (!done) return finish('agent ended without a result');
        finish(null);
      });
    } catch (err) {
      signal('SIGKILL'); // the child may run already
      notStarted();
      finish(`could not start the agent: ${err.message}`);
    }
    return promise;
  }

  // Ends the running turn: SIGTERM, up to graceMs for the turn to end, then SIGKILL for the whole group.
  async function end(message, graceMs) {
    const turn = current;
    if (!turn) return;
    turn.kill({ message }, graceMs);
    const hard = setTimeout(() => turn.signal('SIGKILL'), graceMs); // keeps the loop alive
    await turn.promise;
    clearTimeout(hard);
  }

  return {
    get sessionId() {
      return sessionId;
    },
    get busy() {
      return current !== null;
    },
    /** The questions of the agent that wait for the user's next message: [{ question, choices }]. */
    get questions() {
      return questions.open;
    },
    async send(text) {
      checkChatText(text);
      if (current) throw new Error('the agent is busy with the previous message');
      return runTurn(questions.answer(text));
    },
    /** Cancels the running turn: SIGTERM now, SIGKILL after the grace period. */
    stop() {
      current?.kill({ message: null });
    },
    /** Ends the running turn and forgets the conversation. The next message starts a new one. */
    async reset(graceMs = KILL_GRACE_MS) {
      await end('the chat was reset', graceMs);
      sessionId = randomUUID();
      started = false;
      questions.clear();
      onEvent({ type: 'reset' });
    },
    /** For shutdown. */
    close: (graceMs = KILL_GRACE_MS) => end('the app is shutting down', graceMs),
    /** For a crash: SIGKILL the group now, synchronously. */
    killNow() {
      current?.signal('SIGKILL');
    },
  };
}
