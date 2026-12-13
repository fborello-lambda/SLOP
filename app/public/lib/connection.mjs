// Reconnect policy for the page's WebSocket. Pure: no DOM.

// Wait times between tries, in ms. The last one repeats.
export const RETRY_MS = [1000, 2000, 5000, 10000];

export function retryDelay(attempt) {
  return RETRY_MS[Math.min(Math.max(0, attempt), RETRY_MS.length - 1)];
}

// After the socket closes, the page asks /api/status. A 401 means the session is gone: the backend
// restarted with a new token, or the cookie expired. A retry cannot help then, so the page asks for a new
// launch link. Any other answer, also none at all, means try again later.
export function afterClose(probeStatus) {
  return probeStatus === 401 ? 'session' : 'retry';
}
