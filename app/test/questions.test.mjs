// The questions that `ask_user` sends to the chat: which tool results open one, and what the agent gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedInChat, createQuestions } from '../server/agents/questions.mjs';

const call = (id, input, server = 'slop', tool = 'ask_user') => ({ type: 'tool_call', id, server, tool, input });
const result = (id, text) => ({ type: 'tool_result', id, ok: true, text });
const ASKED = 'ask_user: asked_in_chat\nThe question is on the user\'s screen.';

test('only the asked_in_chat result of ask_user opens a question', () => {
  assert.equal(askedInChat(ASKED), true);
  // An agent CLI may hand over the structured result in place of the text.
  assert.equal(askedInChat(JSON.stringify({ tool: 'ask_user', verdict: 'asked_in_chat', ok: true })), true);
  for (const text of ['ask_user: answered\nThe user answered: 2 m', 'ask_user: unanswered', 'check: asked_in_chat', JSON.stringify({ tool: 'check', verdict: 'asked_in_chat' }), '{ask_user: asked_in_chat', 'text\nask_user: asked_in_chat', '', undefined]) {
    assert.equal(askedInChat(text), false, String(text));
  }

  const q = createQuestions({ mcpServer: 'slop' });
  assert.equal(q.see(call('a', { question: 'How high?' })), null);
  assert.equal(q.see(result('a', 'ask_user: answered\nThe user answered: 2 m')), null, 'a form carried the answer');
  assert.equal(q.see(call('b', { question: 'How high?' }, 'other')), null);
  assert.equal(q.see(result('b', ASKED)), null, 'a tool of another server');
  assert.equal(q.see(call('c', { question: 'How high?' }, 'slop', 'check')), null);
  assert.equal(q.see(result('c', ASKED)), null, 'another tool');
  assert.equal(q.see(result('d', ASKED)), null, 'a result without its call');
  assert.equal(q.see(call('e', { question: 7 })), null);
  assert.equal(q.see(result('e', ASKED)), null, 'a call without a question');
  assert.deepEqual(q.open, []);
  assert.equal(q.answer('hello'), 'hello');
});

test('the next message answers every open question, once', () => {
  const q = createQuestions({ mcpServer: 'slop' });
  q.see(call('a', { question: 'How high?', choices: ['1 m', 2, { x: 1 }, '2 m'] }));
  assert.deepEqual(q.see(result('a', ASKED)), { question: 'How high?', choices: ['1 m', '2 m'] });
  q.see(call('b', { question: 'How fast?' }));
  q.see(call('c', { question: 'Never answered' }));
  q.see(result('b', ASKED));
  q.endTurn(); // the call c got no result
  assert.equal(q.see(result('c', ASKED)), null, 'a result of the turn before');
  assert.deepEqual(q.open, [{ question: 'How high?', choices: ['1 m', '2 m'] }, { question: 'How fast?', choices: [] }]);
  q.open[0].question = 'changed';
  assert.equal(q.open[0].question, 'How high?', 'open is a copy');

  assert.equal(q.answer('2 m, slowly'), ['The user answers the questions you asked with ask_user.', 'Question 1: How high?', 'Question 2: How fast?', 'Answer of the user: 2 m, slowly'].join('\n'));
  assert.deepEqual(q.open, []);
  q.endTurn();
  assert.equal(q.answer('next'), 'next');
});

test('an answer that reached nobody leaves its questions open, before newer ones', () => {
  const q = createQuestions({ mcpServer: 'slop' });
  q.see(call('a', { question: 'How high?' }));
  q.see(result('a', ASKED));
  q.answer('2 m');
  assert.deepEqual(q.undoAnswer(), [{ question: 'How high?', choices: [] }]);
  assert.deepEqual(q.undoAnswer(), [], 'once');
  q.endTurn();
  assert.equal(q.answer('2 m'), 'The user answers the question you asked with ask_user.\nQuestion: How high?\nAnswer of the user: 2 m');
  q.endTurn();
  assert.deepEqual(q.undoAnswer(), [], 'a turn that ran keeps its answer');

  q.see(call('b', { question: 'How fast?' }));
  q.see(result('b', ASKED));
  q.clear();
  assert.deepEqual(q.open, []);
});
