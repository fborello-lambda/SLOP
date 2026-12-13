// Placeholder page until the stage rail lands (#40): it shows that the session reaches the backend.
const line = document.getElementById('link');

async function show() {
  const res = await fetch('/api/status');
  if (!res.ok) throw new Error(`status ${res.status}`);
  const status = await res.json();
  line.textContent = `Connected. slop binary: ${status.slop ? 'found' : 'not found, run cargo build -p slop'}.`;
}

const ws = new WebSocket(`ws://${location.host}/ws`);
ws.onopen = () => show().catch((err) => (line.textContent = `The backend refused the status request: ${err.message}.`));
ws.onclose = () => (line.textContent = 'Not connected. Open the launch link from the terminal again.');
