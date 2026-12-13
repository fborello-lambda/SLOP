// Agent adapters by name. An adapter says how to run one agent CLI for one turn and how to read its output.
import { createClaudeAdapter } from './claude.mjs';

/**
 * The session (session.mjs) spawns the command with an arg array. An adapter spawns nothing and calls no SDK.
 *
 * @typedef {object} AgentAdapter
 * @property {string} name
 * @property {string[]} [envPrefixes]  environment variables with these prefixes reach the CLI, for its login
 * @property {(turn: TurnOptions) => { command: string, args: string[], stdin: string }} command
 * @property {(line: string) => AgentEvent[]} parseLine  one stdout line in, zero or more events out
 *
 * @typedef {object} TurnOptions
 * @property {string}   text              the user message. Send it on stdin, never in argv.
 * @property {string}   sessionId         a UUID that names the conversation
 * @property {boolean}  resume            true once a turn of this conversation has succeeded
 * @property {string}   mcpServer         the MCP server name in the config, "slop"
 * @property {string}   mcpConfigPath     JSON file: { mcpServers: { slop: { command, args } } }
 * @property {string}   systemPromptPath  text file with the app skills
 * @property {string[]} allowedTools      plain MCP tool names, for example ["check", "trace"]
 *
 * The command must start the MCP servers of the config anew for each turn, and end them with the turn.
 * After a question to the chat, slop mcp refuses its other tools until it ends (SLOP_ASK=chat, config.mjs).
 *
 * A turn succeeds only with one `done` that has ok: true and exit code 0. `server` is null for a tool
 * that is not an MCP tool. The session adds turn_start, turn_end { ok }, error { message } and reset.
 * @typedef {(
 *   | { type: 'session', id: string, mcpServers?: object[] }
 *   | { type: 'text', text: string }
 *   | { type: 'tool_call', id: string, server: string | null, tool: string, input: object }
 *   | { type: 'tool_result', id: string, ok: boolean, text: string }
 *   | { type: 'done', ok: boolean, text?: string }
 * )} AgentEvent
 */

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export function createAdapterRegistry() {
  const factories = new Map();
  return {
    register(name, factory) {
      if (!NAME.test(name)) throw new Error(`adapter name must match ${NAME}, got "${name}"`);
      if (typeof factory !== 'function') throw new Error(`adapter "${name}" needs a factory function`);
      factories.set(name, factory);
    },
    names: () => [...factories.keys()],
    create(name, options = {}) {
      const factory = factories.get(name);
      if (!factory) throw new Error(`unknown agent "${name}", known agents: ${[...factories.keys()].join(', ')}`);
      const adapter = factory(options);
      if (typeof adapter?.command !== 'function' || typeof adapter?.parseLine !== 'function') {
        throw new Error(`agent adapter "${name}" must define command() and parseLine()`);
      }
      return adapter;
    },
  };
}

export function defaultRegistry() {
  const reg = createAdapterRegistry();
  reg.register('claude', createClaudeAdapter);
  return reg;
}
