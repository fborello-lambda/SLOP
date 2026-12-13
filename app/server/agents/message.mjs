// The one check for a chat message. The pool runs it before it accepts a message, the session before a turn.
export const MAX_MESSAGE = 16 * 1024;

export function checkChatText(text) {
  if (typeof text !== 'string') throw new Error('the message text must be a string');
  if (text.trim() === '') throw new Error('empty message');
  if (text.length > MAX_MESSAGE) throw new Error(`message too long: at most ${MAX_MESSAGE} characters`);
  return text;
}
