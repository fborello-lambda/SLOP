#!/usr/bin/env node
// A scripted agent CLI for ask.test.mjs. It has no model. It prints the stream-json lines of a
// `claude -p` run, but its tool calls are real: it starts the MCP server of --mcp-config (the built
// `slop mcp`) as a client without an answer form, and prints what the server answers.
//
// First turn: it calls ask_user with AGENT_QUESTION, then check. A later turn, whose message is marked
// as an answer, repeats the message it got and calls build for a node that does not exist.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', async () => {
  const args = process.argv.slice(2);
  const at = (flag) => args[args.indexOf(flag) + 1];
  const session = args.includes('--resume') ? at('--resume') : at('--session-id');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const done = () => out({ type: 'result', subtype: 'success', is_error: false, session_id: session, result: '' });
  out({ type: 'system', subtype: 'init', session_id: session, tools: [], mcp_servers: [{ name: 'slop', status: 'connected' }] });
  const answered = stdin.includes('Answer of the user:');
  if (answered) out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [{ type: 'text', text: `got: ${stdin}` }] } });

  const server = JSON.parse(readFileSync(at('--mcp-config'), 'utf8')).mcpServers.slop;
  const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let id = 0;
  // A slop without `mcp` (an old build) ends at once. Fail then, do not hang.
  child.once('close', () => {
    if (waiting.size === 0) return;
    process.stderr.write('slop mcp ended before it answered: rebuild it with cargo build -p slop\n');
    process.exit(4);
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
  });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const rpc = (method, params) => new Promise((resolve) => {
    const n = ++id;
    waiting.set(n, (m) => {
      waiting.delete(n);
      resolve(m);
    });
    send({ id: n, method, params });
  });
  // No `elicitation` capability: this client cannot show a form, like an agent CLI in print mode.
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'scripted-agent', version: '0' } });
  send({ method: 'notifications/initialized' });
  const calls = answered ? [['build', { node: 'no-such-node' }]] : [['ask_user', { question: process.env.AGENT_QUESTION, choices: ['yes', 'no'] }], ['check', {}]];
  for (const [i, [name, input]] of calls.entries()) {
    const use = `toolu_${i}`;
    out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: `mcp__slop__${name}`, input }] } });
    const { result } = await rpc('tools/call', { name, arguments: input });
    out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, is_error: result.isError === true, content: result.content }] } });
  }
  child.stdin.end();
  await new Promise((resolve) => child.once('close', resolve));
  done();
});
