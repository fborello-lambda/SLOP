// The cards of the Apply flow in the chat. The agent proposes the whole text of a file, the card shows
// the diff against the file on disk, and the backend writes the file only after the user presses Apply.
// A card keeps its own element and state, so a redraw keeps the scroll place of the diff and the focus.
// It reads the disk and sends the Apply through the functions it is given. It decides nothing about
// safety: it shows a change and sends what the user pressed. All text goes in as text nodes.
import { h } from './dom.js';
import { ALLOWED_PATHS, allowedPath } from '../lib/proposals.mjs';
import { diffCounts, hunks, lineDiff } from '../lib/diff.mjs';

const BUSY_HINT = 'Wait until the agent has finished its turn.';
const OP_CLASS = { '+': 'add', '-': 'del', ' ': 'same' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);
// The diff compares lines without their line ending. Else a file with CRLF on disk shows every line as changed.
const lf = (text) => text.replace(/\r\n/g, '\n');
const utf8Bytes = (text) => new TextEncoder().encode(text).length;

/** The changed parts of a diff as DOM: one element per line, the sign as text, and a line for each run that is left out. */
export function diffView(diff, label) {
  const rows = [];
  const gap = (n) => h('div', { class: 'dl gap' }, `… ${plural(n, 'unchanged line')}`);
  let seen = 0;
  for (const part of hunks(diff)) {
    if (part.gap > 0) rows.push(gap(part.gap));
    for (const d of part.lines) rows.push(h('div', { class: `dl ${OP_CLASS[d.op]}` }, h('span', { class: 'sign' }, d.op), d.text));
    seen += part.gap + part.lines.length;
  }
  if (diff.length > seen) rows.push(gap(diff.length - seen));
  // The chat log is a live region. A screen reader must not read a whole diff when it loads.
  return h('div', { class: 'diff', tabindex: 0, role: 'group', 'aria-label': label, 'aria-live': 'off' }, h('div', { class: 'diff-lines' }, rows));
}

/** The result of the slop check that the backend runs after an Apply: the verdict in words, then the output. */
export function checkEntry({ ok, text }) {
  const [cls, words] = ok === true
    ? ['pass', 'slop check: the invariant holds.']
    : ok === false
      // Exit code 1 of slop check has three causes. The page cannot tell them apart, so it names all three.
      ? ['fail', 'slop check did not pass. Its output says why: the invariant is violated, the spec has an error, or the check could not run. Tell the agent, or ask it for a fix.']
      : ['none', 'slop check gave no verdict.'];
  const out = String(text ?? '');
  return h('li', { class: `msg check ${cls}` },
    h('p', {}, words),
    // The output is the reason when the check did not pass, so it is open then.
    out ? h('details', { open: ok !== true }, h('summary', {}, 'Output of slop check'), h('pre', { tabindex: 0 }, out)) : null);
}

// A change inside a card must not push the end of the chat off the screen while the user reads there.
function keepAtEnd(el, change) {
  const log = el.parentElement;
  const atEnd = log !== null && log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  change();
  if (atEnd) log.scrollTop = log.scrollHeight;
}

function refusedCard(path, text) {
  return h('li', { class: 'proposal refused' },
    h('h3', {}, 'Proposed file ', h('code', {}, path)),
    h('p', { class: 'proposal-note bad' }, `The app cannot write this path. It writes only ${ALLOWED_PATHS}.`),
    h('details', {}, h('summary', {}, 'Proposed text'), h('pre', { tabindex: 0 }, text)));
}

// phase: loading (reads the disk), unread (the read failed), ready (the diff is on screen), writing, written.
function createCard({ path, text }, { loadFile, busy, onApply, changed }) {
  const st = { phase: 'loading', file: null, same: false, error: null, unread: null, bytes: 0 }; // error: why the last Apply failed. unread: why the last read failed.
  let loads = 0;

  const sum = h('p', { class: 'proposal-sum' }, 'Reading the file on disk…');
  const diffSlot = h('div', { class: 'proposal-diff' });
  const note = h('p', { class: 'proposal-note', tabindex: -1, hidden: true });
  const button = h('button', { type: 'button', disabled: true, onclick: () => onApply() }, 'Apply');
  const retry = h('button', { type: 'button', class: 'quiet', hidden: true, onclick: () => load() }, 'Read it again');
  const hint = h('span', { class: 'hint' });
  const actions = h('div', { class: 'proposal-actions' }, button, retry, hint);
  const el = h('li', { class: 'proposal' }, h('h3', {}, 'Proposed file ', h('code', {}, path)), sum, diffSlot, note, actions);

  function say(text, cls) {
    note.textContent = text ?? '';
    note.className = `proposal-note${cls ? ` ${cls}` : ''}`;
    note.hidden = !text;
  }

  // Only the words and the button change here. The diff is drawn when a read ends.
  function draw() {
    const canApply = st.phase === 'ready' && !st.same;
    const offered = canApply || st.phase === 'writing' || (st.phase === 'loading' && !st.same);
    button.hidden = !offered;
    button.textContent = st.phase === 'writing' ? 'Writing…' : 'Apply';
    button.disabled = !canApply || busy();
    retry.hidden = st.phase !== 'unread';
    hint.textContent = offered && st.phase !== 'writing' && busy() ? BUSY_HINT : '';
    actions.hidden = !offered && st.phase !== 'unread';
    el.classList.toggle('written', st.phase === 'written');
    if (st.phase === 'written') say(`Written to disk (${plural(st.bytes, 'byte')}). slop check runs now.`, 'ok');
    else if (st.phase === 'unread') say(`Could not read the file on disk: ${sentence(st.unread)}`, 'bad');
    else if (st.error) say(`Apply failed: ${sentence(st.error)}`, 'bad');
    else say(null);
  }

  function showFile(file) {
    st.file = file;
    st.same = file.exists && file.text === text;
    const diff = lineDiff(file.exists ? lf(file.text) : null, lf(text));
    const { added, removed } = diffCounts(diff);
    let words;
    if (st.same) words = 'This is already on disk.';
    else if (!file.exists) words = `New file, ${plural(added, 'line')}`;
    else if (added + removed === 0) words = 'Only line endings or the last line break differ. No line of text changes.';
    else words = `+${added} −${removed} lines${file.text.includes('\r\n') === text.includes('\r\n') ? '' : '. The line endings differ too. The diff does not show them.'}`;
    sum.textContent = words;
    diffSlot.replaceChildren(...(added + removed > 0 ? [diffView(diff, `Changes to ${path}`)] : []));
  }

  // `wrote` is the entry of a `files` message for this path. If the disk then holds this very text, the card is done.
  async function load(wrote = null) {
    const turn = ++loads;
    st.phase = 'loading';
    draw();
    changed();
    let file = null;
    let failure = null;
    try {
      file = await loadFile(path);
    } catch (err) {
      failure = err?.message ?? String(err);
    }
    if (turn !== loads) return; // a newer read is on its way
    keepAtEnd(el, () => {
      if (file) {
        showFile(file);
        // The disk holds this text, so an Apply that seemed to fail did write, or somebody else did.
        if (st.same) st.error = null;
        const done = wrote !== null && st.same && file.sha256 === wrote.sha256;
        st.phase = done ? 'written' : 'ready';
        if (done) Object.assign(st, { bytes: wrote.bytes ?? utf8Bytes(text), error: null });
      } else {
        Object.assign(st, { phase: 'unread', unread: failure, error: null });
      }
      draw();
    });
    changed();
  }

  load();

  return {
    el,
    path,
    draw,
    phase: () => st.phase,
    /** True while Apply may still write this card: it is not written, and the disk is not known to hold this text. */
    open: () => st.phase !== 'written' && !(st.same && st.phase !== 'unread'),
    ready: () => st.phase === 'ready' && !st.same,
    /** The file of the apply message. `base` names the file on disk that the diff was made against. */
    request: () => ({ path, text, base: st.file.sha256 }),
    writing() {
      Object.assign(st, { phase: 'writing', error: null });
      draw();
    },
    written(bytes) {
      const focused = document.activeElement === button;
      loads++; // a read that is still on its way must not draw over this
      Object.assign(st, { phase: 'written', error: null, bytes: bytes ?? utf8Bytes(text) });
      draw();
      // The button is gone. The keyboard focus goes to the line that says what happened.
      if (focused) note.focus({ preventScroll: true });
    },
    /** Shows why nothing was written, then reads the disk again: the user sees the new state and can apply again. */
    failed(message) {
      st.error = message;
      load();
    },
    /** Another Apply wrote this path, from this browser or another one. */
    onFiles(f) {
      // Our own request is answered by its reply.
      if (st.phase === 'written' || st.phase === 'writing') return;
      st.error = null;
      load(f);
    },
  };
}

/**
 * The proposals of one message of the agent. `loadFile(path)` resolves to the answer of /api/file,
 * `apply(files)` sends the apply message and resolves to { files }, `busy()` is true while the agent runs a turn.
 */
export function createProposalGroup({ loadFile, apply, busy }) {
  const cards = []; // only the cards with a path that Apply can write
  let bar = null;

  // One request, so one slop check runs on all the files together. Spec files depend on each other.
  async function send(list) {
    const todo = list.filter((c) => c.ready());
    if (todo.length === 0 || busy()) return;
    for (const c of todo) c.writing();
    drawBar();
    try {
      const reply = await apply(todo.map((c) => c.request()));
      const wrote = Array.isArray(reply?.files) ? reply.files : [];
      for (const c of todo) c.written(wrote.find((f) => f.path === c.path)?.bytes);
    } catch (err) {
      for (const c of todo) c.failed(err?.message ?? String(err));
    }
    drawBar();
  }

  function drawBar() {
    if (!bar) return;
    const left = cards.filter((c) => c.open());
    const phases = left.map((c) => c.phase());
    const writing = phases.includes('writing');
    const unread = phases.includes('unread');
    const twice = new Set(left.map((c) => c.path)).size < left.length;
    bar.el.hidden = left.length < 2;
    bar.button.textContent = writing ? 'Writing…' : `Apply all ${left.length} files`;
    bar.button.disabled = busy() || writing || unread || twice || phases.includes('loading');
    bar.hint.textContent = twice ? 'Two proposals name the same file. Apply them one by one.'
      : unread ? 'One file on disk could not be read. Read it again first.'
        : busy() ? BUSY_HINT
          : 'Writes all files, then runs slop check once.';
  }

  return {
    /** The card of one proposed file, as a chat entry. It starts to read the file on disk at once. */
    add(proposal) {
      if (!allowedPath(proposal.path)) return refusedCard(proposal.path, proposal.text);
      const card = createCard(proposal, { loadFile, busy, onApply: () => send([card]), changed: drawBar });
      cards.push(card);
      return card.el;
    },
    /** Call after the last add(): the "Apply all" entry, or null when the message holds fewer than two files to write. */
    finish() {
      if (cards.length < 2) return null;
      const button = h('button', { type: 'button', disabled: true, onclick: () => send(cards) });
      const hint = h('span', { class: 'hint' });
      bar = { el: h('li', { class: 'proposal-all' }, h('div', { class: 'proposal-actions' }, button, hint)), button, hint };
      drawBar();
      return bar.el;
    },
    /** Draws the buttons again, after the agent started or ended a turn. */
    draw() {
      for (const c of cards) c.draw();
      drawBar();
    },
    /** A `files` message: every open card of a written path reads the disk again. */
    onFiles(files) {
      for (const f of files) for (const c of cards) if (c.path === f.path) c.onFiles(f);
    },
  };
}
