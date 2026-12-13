// One agent session per project. A project is a folder with a slop.toml. Its session starts with its
// first message and keeps its own conversation, its own empty working folder and its own MCP config.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpConfig } from '../config.mjs';
import { checkChatText } from './message.mjs';
import { createAgentSession } from './session.mjs';

export const MCP_SERVER = 'slop';

/**
 * @param {object} o
 * @param {{ id: string, dir: string }[]} o.projects  the first one is the default
 * @param {object} o.adapter   from the registry
 * @param {string} o.slopBin   the built slop binary
 * @param {string} o.work      a private folder of this run, for the config and the working folders
 * @param {string} o.systemPromptPath
 * @param {string[]} o.allowedTools
 * @param {(project: string, event: object) => void} o.onEvent
 */
export function createAgentPool({ projects, adapter, slopBin, work, systemPromptPath, allowedTools, onEvent, env, turnTimeoutMs }) {
  const sessions = new Map();
  let closed = false;

  function project(id = projects[0].id) {
    const p = projects.find((x) => x.id === id);
    if (!p) throw new Error(`unknown project ${JSON.stringify(id)}, known projects: ${projects.map((x) => x.id).join(', ')}`);
    return p;
  }

  function open(p) {
    // The agent runs in an empty folder, so it picks up no project file and no settings. It reaches
    // the project only through `slop mcp`.
    const dir = mkdtempSync(join(work, 'project-'));
    const mcpConfigPath = join(dir, 'mcp.json');
    writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig({ root: p.dir, slopBin }), null, 2));
    mkdirSync(join(dir, 'cwd'));
    return createAgentSession({
      adapter,
      cwd: join(dir, 'cwd'),
      mcpServer: MCP_SERVER,
      mcpConfigPath,
      systemPromptPath,
      allowedTools,
      env,
      turnTimeoutMs,
      onEvent: (event) => onEvent(p.id, event),
    });
  }

  const all = () => [...sessions.values()];
  return {
    name: adapter.name,
    busy: (id) => sessions.get(project(id).id)?.busy ?? false,
    /** The questions of the agent that wait for the user's next message. */
    questions: (id) => sessions.get(project(id).id)?.questions ?? [],
    /** Starts a turn and returns at once. The turn reports through events, up to turn_end. */
    chat(id, text) {
      const p = project(id);
      checkChatText(text);
      if (closed) throw new Error('the app is shutting down');
      if (!sessions.has(p.id)) sessions.set(p.id, open(p));
      const session = sessions.get(p.id);
      if (session.busy) throw new Error('the agent is busy with the previous message');
      session.send(text).catch((err) => onEvent(p.id, { type: 'error', message: err.message }));
    },
    cancel(id) {
      sessions.get(project(id).id)?.stop();
    },
    /** Ends the turn of one project and forgets its conversation. Other projects keep theirs. */
    async reset(id) {
      const p = project(id);
      const session = sessions.get(p.id);
      if (session) await session.reset();
      else onEvent(p.id, { type: 'reset' });
    },
    /** For shutdown: ends every turn and takes no new message. */
    close(graceMs) {
      closed = true;
      return Promise.all(all().map((s) => s.close(graceMs)));
    },
    killNow() {
      closed = true;
      for (const s of all()) s.killNow();
    },
  };
}

/** Registers the chat messages on the hub. Without a pool they fail with `off`, the reason. */
export function handleAgentMessages(hub, { pool, projects, off }) {
  const agents = () => {
    if (!pool) throw new Error(`the agent is off: ${off}`);
    return pool;
  };
  hub.handle('chat', async (m) => {
    agents().chat(m.project, m.text);
    return {};
  });
  hub.handle('cancel', async (m) => {
    agents().cancel(m.project);
    return {};
  });
  hub.handle('reset', async (m) => {
    await agents().reset(m.project);
    return {};
  });
  hub.status('agent', () => pool?.name ?? null);
  // `questions` lets a page that opens or reconnects show a question it did not see arrive.
  hub.status('projects', () => projects.map((p) => ({ id: p.id, busy: pool?.busy(p.id) ?? false, questions: pool?.questions(p.id) ?? [] })));
}
