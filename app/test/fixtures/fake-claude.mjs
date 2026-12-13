#!/usr/bin/env node
// Fake `claude -p --output-format stream-json`, for the tests and for smoke-chat.mjs. The lines follow
// a real run: system init, assistant content blocks, user tool_result, result.
// FAKE_MODE: ok (default), fail, crash, hang, ask: call ask_user and get asked_in_chat back, as slop mcp
// answers a client without an answer form, or stubborn: ignore SIGTERM, start a grandchild that
// ignores it too, write its pid to FAKE_PID_OUT and hang. FAKE_MODE_FILE, if it exists, replaces
// FAKE_MODE for each run. FAKE_ARGS_OUT: file to write argv, stdin and the working folder to.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  if (process.env.FAKE_ARGS_OUT) writeFileSync(process.env.FAKE_ARGS_OUT, JSON.stringify({ args, stdin, cwd: process.cwd() }));
  const at = (flag) => args[args.indexOf(flag) + 1];
  const session = args.includes('--resume') ? at('--resume') : at('--session-id');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const file = process.env.FAKE_MODE_FILE;
  const mode = (file && existsSync(file) ? readFileSync(file, 'utf8').trim() : process.env.FAKE_MODE) || 'ok';
  if (mode === 'stubborn') {
    process.on('SIGTERM', () => {});
    const g = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' });
    writeFileSync(process.env.FAKE_PID_OUT, String(g.pid));
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'hang') {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === 'crash') {
    process.stderr.write('fake: boom\n');
    process.exit(3);
  }
  out({ type: 'system', subtype: 'init', session_id: session, tools: [], mcp_servers: [{ name: 'slop', status: 'connected' }] });
  if (mode === 'ask') {
    out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [
      { type: 'tool_use', id: 'toolu_q', name: 'mcp__slop__ask_user', input: { question: 'What must never happen?', choices: ['overflow', 'dry run', 7] } },
    ] } });
    out({ type: 'user', session_id: session, message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_q', is_error: false, content: [{ type: 'text', text: 'ask_user: asked_in_chat\nThe question is on the user\'s screen. End your turn now.' }] },
    ] } });
    out({ type: 'result', subtype: 'success', is_error: false, session_id: session, result: '' });
    return;
  }
  process.stdout.write('not json\n');
  out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [
    { type: 'text', text: `echo: ${stdin}` },
    { type: 'tool_use', id: 'toolu_1', name: 'mcp__slop__check', input: { spec: 'quint/tank_pump/system_v2.qnt' } },
  ] } });
  out({ type: 'user', session_id: session, message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'toolu_1', is_error: false, content: [{ type: 'text', text: '{"verdict":"holds"}' }] },
  ] } });
  out({ type: 'rate_limit_event', rate_limit_info: {} });
  if (mode === 'fail') {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: session, result: 'it broke' });
  } else {
    out({ type: 'result', subtype: 'success', is_error: false, session_id: session, result: 'done' });
  }
});
