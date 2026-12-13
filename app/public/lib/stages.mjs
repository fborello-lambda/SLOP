// The stage rail. Every stage always has a status. It comes from two places: what the backend finds on
// disk (/api/stages), and the results of the agent's slop tool calls in this chat. A tool_call and its
// tool_result share an id, and the first line of the result text is "<tool>: <verdict>". When a stage
// gets a new result, every later stage that had one turns stale: its input changed. An Apply writes
// spec files, so it turns every result stale, and the slop check after it sets the spec stage. Pure: no DOM.

// `notYet` is the issue that builds the stage. Until then the stage says so, and shows no empty panel.
export const STAGES = [
  { id: 'chat', label: 'Chat' },
  { id: 'diagram', label: 'Diagram' },
  { id: 'spec', label: 'Spec' },
  { id: 'logic', label: 'Logic' },
  { id: 'hardware', label: 'Hardware' },
  { id: 'build', label: 'Build' },
  { id: 'flash', label: 'Flash', notYet: 42 },
  { id: 'larp', label: 'LARP' },
  { id: 'proof', label: 'Proof', beta: true },
  { id: 'report', label: 'Report', notYet: 44 },
];

// "on disk" says only that the files exist. The page does not compare them with the spec.
export const STATUS_TEXT = {
  ready: 'ready',
  asking: 'asks you',
  ondisk: 'on disk',
  sample: 'reference',
  todo: 'not run',
  off: 'off',
  notyet: 'not yet',
  running: 'running',
  pass: 'done',
  fail: 'failed',
  stale: 'stale, run again',
};

// slop mcp tool -> the stage its result belongs to.
// `ask_user` belongs to no stage: a question changes no result. The chat stage shows it as "asks you".
export const TOOL_STAGE = {
  check: 'spec',
  trace: 'spec',
  generate: 'logic',
  generate_check: 'logic',
  build: 'build',
  replay_host: 'larp',
  larp: 'larp',
  report_sign: 'report',
  report_verify: 'report',
};

// `slop trace` looks for a violation to replay. On the project spec it reports "holds" as an error,
// which is not a failed check. So its result is only a note on the stage.
const NOTE_ONLY = new Set(['trace']);
const HAS_RESULT = new Set(['pass', 'fail']);
const order = (id) => STAGES.findIndex((s) => s.id === id);

// "./quint//a.qnt" and "quint/a.qnt" name the same spec.
export function normSpec(p) {
  if (typeof p !== 'string') return null;
  const parts = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

// "check: holds" -> { tool: "check", verdict: "holds" }.
export function parseResultHead(text) {
  const first = String(text ?? '').split('\n', 1)[0];
  const m = /^([a-z_]+): (.+)$/.exec(first);
  return m ? { tool: m[1], verdict: m[2].trim() } : null;
}

/**
 * The results of this chat: { results: { [stage]: { status, verdict, note } }, calls, asking }.
 * `asking` is true while a question of the agent waits for the user's next message.
 */
export function initialResults() {
  return { results: {}, calls: {}, asking: false };
}

function setResult(state, id, patch) {
  const results = { ...state.results, [id]: { verdict: null, note: null, ...state.results[id], ...patch } };
  for (const s of STAGES.slice(order(id) + 1)) {
    if (HAS_RESULT.has(results[s.id]?.status)) results[s.id] = { ...results[s.id], status: 'stale' };
  }
  return { ...state, results };
}

// A turn that ended, a lost connection or a reset: a tool call with no result yet never gets one.
function withoutRunning(state) {
  const results = {};
  for (const [id, r] of Object.entries(state.results)) if (r.status !== 'running') results[id] = r;
  return { ...state, results, calls: {} };
}

// An Apply wrote slop.toml or a spec file: no earlier result of this chat stands.
function allStale(state) {
  if (!Object.values(state.results).some((r) => HAS_RESULT.has(r.status))) return state;
  const results = {};
  for (const [id, r] of Object.entries(state.results)) results[id] = HAS_RESULT.has(r.status) ? { ...r, status: 'stale' } : r;
  return { ...state, results };
}

// The slop check that the backend runs after an Apply. It checks the project spec, so it sets the spec stage.
const APPLY_CHECK = 'slop check after Apply';
function applyCheck(state, msg) {
  const now = { verdict: null, note: null, ...state.results.spec };
  if (msg.state === 'running') return { ...state, results: { ...state.results, spec: { ...now, status: 'running' } } };
  if (msg.state !== 'done') return state;
  if (msg.ok === true) return setResult(state, 'spec', { status: 'pass', verdict: 'holds', note: APPLY_CHECK });
  if (msg.ok === false) return setResult(state, 'spec', { status: 'fail', verdict: 'failed', note: APPLY_CHECK });
  // No verdict: the stage does not keep "running", and it does not get a result. The verdict of an
  // earlier check goes with the running status: it was about other files.
  const spec = now.status === 'running' ? { ...now, status: null, verdict: null } : { status: null, ...now };
  return { ...state, results: { ...state.results, spec: { ...spec, note: `${APPLY_CHECK}: no verdict` } } };
}

// projectSpec is the spec in slop.toml. A check that names another spec (the demo's v1, which must fail)
// is a note. It does not set the result of the stage. The same holds while the project spec is not known.
export function reduceResults(state, msg, { projectSpec = null } = {}) {
  if (msg?.type === 'reconnected') return withoutRunning(state);
  if (msg?.type === 'files') return allStale(state);
  if (msg?.type === 'check') return applyCheck(state, msg);
  if (msg?.type !== 'agent') return state;
  const e = msg.event ?? {};
  if (e.type === 'reset') return initialResults();
  if (e.type === 'question') return { ...state, asking: true };
  // The next message of the user starts a turn, and is the answer.
  if (e.type === 'turn_start') return state.asking ? { ...state, asking: false } : state;
  if (e.type === 'turn_end') return Object.keys(state.calls).length > 0 || Object.values(state.results).some((r) => r.status === 'running') ? withoutRunning(state) : state;
  if (e.type === 'tool_call' && e.server === 'slop' && Object.hasOwn(TOOL_STAGE, e.tool)) {
    const stage = TOOL_STAGE[e.tool];
    const spec = typeof e.input?.spec === 'string' ? normSpec(e.input.spec) : null;
    const side = spec !== null && (projectSpec === null || spec !== normSpec(projectSpec));
    const calls = { ...state.calls, [e.id]: { tool: e.tool, stage, spec, side } };
    if (side || NOTE_ONLY.has(e.tool)) return { ...state, calls };
    return { ...state, calls, results: { ...state.results, [stage]: { verdict: null, note: null, ...state.results[stage], status: 'running' } } };
  }
  if (e.type === 'tool_result' && Object.hasOwn(state.calls, e.id)) {
    const call = state.calls[e.id];
    const calls = { ...state.calls };
    delete calls[e.id];
    const head = parseResultHead(e.text);
    if (call.side || NOTE_ONLY.has(call.tool)) {
      const verdict = head?.verdict ?? (e.ok ? 'ok' : 'error');
      const note = call.side ? `${call.tool} on ${call.spec}: ${verdict}` : `${call.tool}: ${verdict}`;
      return { ...state, calls, results: { ...state.results, [call.stage]: { status: null, verdict: null, ...state.results[call.stage], note } } };
    }
    // A stub tool of slop mcp answers "not implemented yet". That is no failure of the stage.
    if (/not implemented yet|is not available yet/.test(String(e.text ?? ''))) {
      const results = { ...state.results };
      delete results[call.stage];
      return { ...state, calls, results };
    }
    return setResult({ ...state, calls }, call.stage, { status: e.ok ? 'pass' : 'fail', verdict: head?.verdict ?? null, note: call.tool });
  }
  return state;
}

/**
 * What the rail shows for each stage: a result of this chat wins over what is on disk.
 * `disk` is the answer of /api/stages: { [stage]: { status, note, text? } }. `text` replaces the usual
 * words of the status. `agent` is null when the agent is off.
 */
export function stageViews(disk, live, { agent = null } = {}) {
  return STAGES.map((s, i) => {
    const chat = !agent ? { status: 'off', note: 'the agent is off' }
      : live.asking ? { status: 'asking', note: 'the agent waits for your answer' } : { status: 'ready', note: `agent ${agent}` };
    const d = s.id === 'chat' ? chat : disk?.[s.id] ?? null;
    const r = live.results[s.id];
    // A stage that is not built yet stays "not yet", also when a tool of it ran in the chat.
    const status = s.notYet ? 'notyet' : r?.status ?? d?.status ?? 'todo';
    const notes = [r?.verdict, r?.note, r?.status && !s.notYet ? null : d?.note].filter(Boolean);
    const text = (status === d?.status && typeof d.text === 'string' ? d.text : null) ?? STATUS_TEXT[status] ?? status;
    return { ...s, n: i + 1, status, text, note: notes.join(', ') };
  });
}
