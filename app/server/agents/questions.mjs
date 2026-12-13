// `ask_user` through the chat. An agent CLI in print mode has no answer form, so `slop mcp` answers the
// tool call with the verdict `asked_in_chat` and the agent ends its turn. This module keeps the question
// from the tool call, so the page can show it, and marks the user's next message as its answer, so the
// agent gets question and answer together.

/** The first line of the `ask_user` result when the question waits for the user in the chat. */
export const ASKED_IN_CHAT = 'ask_user: asked_in_chat';
const MAX_CHOICES = 12;

export function createQuestions({ mcpServer }) {
  const calls = new Map(); // tool call id -> question, for the calls of the running turn
  let open = []; // questions that wait for the user's next message

  return {
    get open() {
      return open.length;
    },
    /** Takes one agent event. Returns the question that now waits for the user, or null. */
    see(ev) {
      if (ev.type === 'tool_call' && ev.server === mcpServer && ev.tool === 'ask_user' && typeof ev.input?.question === 'string') {
        const choices = Array.isArray(ev.input.choices) ? ev.input.choices.filter((c) => typeof c === 'string').slice(0, MAX_CHOICES) : [];
        calls.set(ev.id, { question: ev.input.question, choices });
        return null;
      }
      if (ev.type !== 'tool_result' || !calls.has(ev.id)) return null;
      const q = calls.get(ev.id);
      calls.delete(ev.id);
      if (String(ev.text ?? '').split('\n', 1)[0] !== ASKED_IN_CHAT) return null;
      open.push(q);
      return q;
    },
    /** The turn ended: a call without a result gets none. */
    endTurn() {
      calls.clear();
    },
    /** The message for the agent: the user's text, marked as the answer to the open questions. */
    answer(text) {
      if (open.length === 0) return text;
      const asked = open;
      open = [];
      const lines = asked.length === 1 ? [`Question: ${asked[0].question}`] : asked.map((q, i) => `Question ${i + 1}: ${q.question}`);
      return [
        asked.length === 1 ? 'The user answers the question you asked with ask_user.' : 'The user answers the questions you asked with ask_user.',
        ...lines,
        `Answer of the user: ${text}`,
      ].join('\n');
    },
    clear() {
      calls.clear();
      open = [];
    },
  };
}
