// SLOP web app, the container: it holds the state, talks to the backend and hands plain data to the
// views in ui/views.js. The decisions live in lib/*.mjs and have tests. Text from the agent and from
// project files is always set as text, never as HTML.
import { $, h } from './ui/dom.js';
import { createLink } from './ui/net.js';
import { railButtons, panelHead, notYetPanel, diagramFigures, specPanel, logicPanel, hardwarePanel, buildPanel, proofPanel } from './ui/views.js';
import { initialResults, reduceResults, stageViews } from './lib/stages.mjs';

const WIDE = matchMedia('(min-width: 900px)');

const app = {
  status: { slop: false, agent: null, projects: [] },
  projectId: null,
  project: null, // /api/project of the chosen project, or null without a slop.toml
  disk: null, // /api/stages
  chats: new Map(), // project id -> { log, results, calls, busy }
  selected: 'chat', // the stage chosen in the rail
  shown: 'diagram', // the stage in the panel. On a wide screen the chat sits next to it.
  logicNode: null,
  link: null,
};

function chatOf(id = app.projectId) {
  if (!app.chats.has(id)) app.chats.set(id, { log: h('ol', { class: 'chat-log', 'aria-live': 'polite' }), results: initialResults(), calls: new Map(), busy: false });
  return app.chats.get(id);
}

async function api(path, params = {}) {
  const query = new URLSearchParams({ ...params, ...(app.projectId ? { project: app.projectId } : {}) });
  const res = await fetch(`${path}?${query}`);
  if (!res.ok) throw Object.assign(new Error(`${path}: ${res.status}`), { status: res.status });
  return res.json();
}

const request = (msg) => app.link.request({ ...msg, project: app.projectId });

// ---------- connection ----------

function setLink(text, state) {
  $('link').textContent = text;
  $('link').dataset.state = state;
}

function onLinkState(s) {
  if (s.state === 'open') {
    refreshStatus();
    if (s.reconnected) {
      // Whatever ran during the gap is lost: no tool_result will come.
      for (const [id, chat] of app.chats) {
        chat.busy = false;
        chat.results = reduceResults(chat.results, { type: 'reconnected' });
        addChat('system', 'Connected again. Anything that ran during the gap is not shown.', id);
      }
      renderChatState();
      loadProject();
    }
  } else if (s.state === 'session') {
    setLink('No session', 'down');
    $('nosession').hidden = false;
    $('work').hidden = true;
    $('rail-box').hidden = true;
  } else {
    setLink(`Disconnected. Retrying in ${Math.round(s.delayMs / 1000)} s`, 'down');
  }
}

async function refreshStatus() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) return;
    app.status = await res.json();
    const projects = app.status.projects ?? [];
    app.projectId ??= projects[0]?.id ?? null;
    // A page that opens in the middle of a turn still offers "Stop the turn".
    for (const p of projects) chatOf(p.id).busy = p.busy;
    renderChatState();
    $('project-box').hidden = projects.length < 2;
    $('project').replaceChildren(...projects.map((p) => h('option', { value: p.id, selected: p.id === app.projectId ? true : null }, p.id === '.' ? 'this repo' : p.id)));
    setLink(app.status.agent ? `Connected. Agent ${app.status.agent}.` : 'Connected. The agent is off: build slop with cargo build -p slop.', 'ok');
    renderRail();
  } catch {
    // the status line keeps its last text
  }
}

function onServer(m) {
  if (m.type === 'error') return addChat('error', m.message);
  if (m.type !== 'agent') return;
  const id = m.project ?? app.projectId;
  const chat = chatOf(id);
  const before = chat.results;
  chat.results = reduceResults(chat.results, m, { projectSpec: id === app.projectId ? app.project?.spec ?? null : null });
  onAgent(m.event, id);
  if (id !== app.projectId) return;
  if (chat.results !== before) renderRail();
  // A turn may have written files: a spec, generated logic, a build.
  if (m.event.type === 'turn_end' || (m.event.type === 'tool_result' && m.event.ok)) loadProject();
}

// ---------- stages ----------

const views = () => stageViews(app.disk, chatOf().results, { agent: app.status.agent });

function select(id) {
  app.selected = id;
  if (id !== 'chat') app.shown = id;
  document.body.dataset.stage = id;
  // On a phone the list of stages closes, so the stage itself is on the screen.
  if (!WIDE.matches) $('rail-box').open = false;
  renderRail();
  if (id === 'chat') $('chat-input').focus({ preventScroll: true });
  else renderPanel();
}

function renderRail() {
  const all = views();
  $('rail').replaceChildren(...railButtons(all, app.selected, app.shown, select));
  const now = all.find((v) => v.id === app.selected);
  $('rail-summary').replaceChildren(h('span', {}, `Stage ${now.n} of ${all.length}: ${now.label}`), h('span', { class: `s ${now.status}` }, now.text));
  const shown = all.find((v) => v.id === app.shown);
  $('panel-head').replaceChildren(...panelHead(shown));
}

let vizPromise = null;
function viz() {
  // A failed import is not kept, so the next visit can try again.
  vizPromise ??= import('/vendor/viz.js').then((m) => m.instance()).catch((err) => {
    vizPromise = null;
    throw err;
  });
  return vizPromise;
}

const imageUrls = new Map();
async function boardImage(board, file) {
  const key = `${app.projectId}/${board.node}/${file}`;
  if (!imageUrls.has(key)) {
    const { svg } = await api('/api/hardware/svg', { node: board.node, file });
    // As an image, an SVG runs no script and loads nothing.
    imageUrls.set(key, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
  }
  return imageUrls.get(key);
}

const LOADERS = {
  async diagram() {
    const list = await api('/api/diagrams');
    const v = list.length ? await viz() : null;
    return diagramFigures(list.map((d) => {
      const r = v.render(d.dot, { format: 'svg' });
      return { ...d, svg: r.status === 'success' ? r.output : null, errors: r.errors };
    }));
  },
  spec: async () => specPanel(await api('/api/spec')),
  async logic() {
    const nodes = [...(app.project?.nodes ?? []).map((n) => n.name), ...(app.project?.bench ? ['bench'] : [])];
    if (!nodes.includes(app.logicNode)) app.logicNode = nodes[0] ?? null;
    const src = app.logicNode ? await api('/api/sources', { node: app.logicNode }) : null;
    return logicPanel(nodes, app.logicNode, src, (node) => {
      app.logicNode = node;
      renderPanel();
    });
  },
  hardware: async () => hardwarePanel(await api('/api/hardware'), boardImage),
  build: async () => buildPanel(await api('/api/build')),
  proof: async () => proofPanel(await api('/api/proof').catch((err) => (err.status === 404 ? null : Promise.reject(err)))),
};

let drawing = 0;
async function renderPanel() {
  const view = views().find((v) => v.id === app.shown);
  const body = $('panel-body');
  const turn = ++drawing;
  body.dataset.stage = view.id;
  if (!LOADERS[view.id]) return body.replaceChildren(notYetPanel(view));
  try {
    const kids = await LOADERS[view.id]();
    if (turn === drawing) body.replaceChildren(...kids);
  } catch (err) {
    if (turn !== drawing) return;
    const why = err.status === 404 ? 'This project has no slop.toml yet. Describe the system in the chat first.' : `Could not load this stage: ${err.message}`;
    body.replaceChildren(h('p', { class: 'empty' }, why));
  }
}

// ---------- chat ----------

function addChat(kind, text, id = app.projectId) {
  const { log } = chatOf(id);
  const li = h('li', { class: `msg ${kind}` }, h('p', {}, text));
  log.append(li);
  log.scrollTop = log.scrollHeight;
  return li;
}

function renderChatState() {
  const chat = chatOf();
  if ($('chat-log') !== chat.log) {
    chat.log.id = 'chat-log';
    $('chat-log').replaceWith(chat.log);
  }
  $('chat-send').disabled = chat.busy;
  $('chat-cancel').disabled = !chat.busy;
}

function onAgent(e, id) {
  const chat = chatOf(id);
  switch (e.type) {
    case 'text':
      addChat('agent', e.text, id);
      break;
    case 'tool_call': {
      const name = e.server ? `${e.server} ${e.tool}` : e.tool;
      const args = Object.keys(e.input ?? {}).length ? JSON.stringify(e.input) : '';
      chat.calls.set(e.id, addChat('tool', `${name} ${args}`.trim(), id));
      break;
    }
    case 'tool_result': {
      const head = String(e.text ?? '').split('\n', 1)[0];
      const li = chat.calls.get(e.id);
      chat.calls.delete(e.id);
      if (li) li.append(h('p', { class: e.ok ? 'res ok' : 'res fail' }, head || (e.ok ? 'ok' : 'error')));
      else addChat('tool', head, id);
      break;
    }
    case 'turn_start':
      chat.busy = true;
      break;
    case 'turn_end':
      chat.busy = false;
      break;
    case 'error':
      if (e.message) addChat('error', e.message, id);
      break;
    case 'reset':
      chat.log.replaceChildren();
      chat.calls.clear();
      chat.busy = false;
      addChat('system', 'A new chat. The agent has forgotten the last one.', id);
      break;
    default:
      break;
  }
  if (id === app.projectId) renderChatState();
}

function setupChat() {
  $('chat-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;
    addChat('user', text);
    input.value = '';
    try {
      await request({ type: 'chat', text });
    } catch (err) {
      addChat('error', err.message);
    }
  });
  $('chat-input').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) $('chat-form').requestSubmit();
  });
  const send = (type) => () => request({ type }).catch((err) => addChat('error', err.message));
  $('chat-cancel').addEventListener('click', send('cancel'));
  $('chat-reset').addEventListener('click', send('reset'));
}

// ---------- start ----------

let retryTimer = null;
async function loadProject() {
  clearTimeout(retryTimer);
  try {
    app.project = await api('/api/project').catch((err) => (err.status === 404 ? null : Promise.reject(err)));
    app.disk = await api('/api/stages');
    renderRail();
    await renderPanel();
  } catch (err) {
    if (err.status === 401) return;
    addChat('error', `Could not load the project: ${err.message}. Trying again in 5 s.`);
    retryTimer = setTimeout(loadProject, 5000);
  }
}

async function start() {
  setupChat();
  $('project').addEventListener('change', (ev) => {
    app.projectId = ev.target.value;
    app.project = null;
    app.disk = null;
    renderChatState();
    loadProject();
  });
  // A wide screen always lists the stages. A phone opens the list on a tap.
  const keepOpen = () => {
    if (WIDE.matches) $('rail-box').open = true;
  };
  WIDE.addEventListener('change', keepOpen);
  $('rail-box').addEventListener('toggle', keepOpen);
  await refreshStatus();
  renderChatState();
  renderRail();
  await loadProject();
  app.link = createLink({ onMessage: onServer, onState: onLinkState });
  app.link.open();
}

start();
