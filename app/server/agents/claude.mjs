// Adapter for the Claude Code CLI in print mode with stream-json output.
// The agent gets no built-in tool (--tools ""), only the slop MCP server (--strict-mcp-config) and only
// the allowed tools: --allowedTools with --permission-mode dontAsk denies the rest without a prompt.

export function createClaudeAdapter({ bin = 'claude', model = null } = {}) {
  return {
    name: 'claude',
    envPrefixes: ['ANTHROPIC_', 'CLAUDE_'],
    command(turn) {
      const prefix = `mcp__${turn.mcpServer}__`;
      const args = [
        '-p',
        '--output-format', 'stream-json',
        '--verbose',
        '--strict-mcp-config',
        '--mcp-config', turn.mcpConfigPath,
        '--append-system-prompt-file', turn.systemPromptPath,
        '--tools', '',
        '--allowedTools', turn.allowedTools.map((t) => prefix + t).join(','),
        '--permission-mode', 'dontAsk',
        // Only project settings, and the session runs in an empty folder. So the user's own settings
        // and hooks stay out of the app agent.
        '--setting-sources', 'project',
      ];
      if (model) args.push('--model', model);
      if (turn.resume) args.push('--resume', turn.sessionId);
      else args.push('--session-id', turn.sessionId);
      return { command: bin, args, stdin: turn.text };
    },
    // The lines of a run: "system" with subtype "init", "assistant" and "user" with content blocks, and
    // one "result" at the end. Other lines (rate limits, hooks) are skipped.
    parseLine(line) {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return [];
      }
      if (!msg || typeof msg !== 'object') return [];
      switch (msg.type) {
        case 'system':
          return msg.subtype === 'init' ? [{ type: 'session', id: msg.session_id, mcpServers: msg.mcp_servers ?? [] }] : [];
        case 'assistant':
          return blocks(msg).flatMap((b) => {
            if (b.type === 'text') return [{ type: 'text', text: b.text }];
            if (b.type === 'tool_use') return [toolCall(b)];
            return [];
          });
        case 'user':
          return blocks(msg)
            .filter((b) => b.type === 'tool_result')
            .map((b) => ({ type: 'tool_result', id: b.tool_use_id, ok: b.is_error !== true, text: resultText(b.content) }));
        case 'result':
          return [{ type: 'done', ok: msg.is_error !== true, text: msg.is_error ? msg.result ?? msg.subtype : msg.result }];
        default:
          return [];
      }
    },
  };
}

function blocks(msg) {
  const c = msg.message?.content;
  return Array.isArray(c) ? c.filter((b) => b && typeof b === 'object') : [];
}

function toolCall(b) {
  const m = /^mcp__(.+?)__(.+)$/.exec(b.name ?? '');
  return { type: 'tool_call', id: b.id, server: m ? m[1] : null, tool: m ? m[2] : b.name, input: b.input ?? {} };
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
}
