# App

The SLOP web app: a browser page and the backend that serves it.
The backend binds `127.0.0.1` and serves `app/public/`, two browser libraries under `/vendor/`, `/api/` and the WebSocket at `/ws`.

## Run

```sh
pnpm install
cargo build -p slop          # the agent tools need the built binary
pnpm --filter app dev
pnpm --filter app test
```

`dev` prints the address and a one-time link:

```
SLOP app on http://127.0.0.1:5173/
Open this link once: http://127.0.0.1:5173/?launch=<code>
```

## Session

- The link works one time. It stores the session token in an `HttpOnly`, `SameSite=Lax` cookie and sends the browser on to `/`.
- The token is never printed and never rides in a URL. A new run makes a new token.
- Press Enter in the terminal for a new link, for example for a second browser. The link before it stops working.
- Every route needs the token: pages, `/vendor/`, `/api/` and `/ws`. A program sends it as `authorization: Bearer <token>`.
- Every request needs a `Host` of this server. The WebSocket also needs an `Origin` of this server.
- The cookie belongs to the host in the address, `127.0.0.1`. The SLOP button of the landing page opens that address. `localhost` has no session.
- A browser sends a cookie to every port of its host. So another program that serves `127.0.0.1` on this computer receives the cookie when you open it in the same browser. Run only programs you trust there.

## Environment

| Variable | Default | Use |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to bind. With another address, a request must name that same address in `Host`. |
| `PORT` | `5173` | Port to bind. `0` picks a free port. |
| `SLOP_BIN` | `target/debug/slop`, `target/release/slop`, then `PATH` | The built `slop` binary. A relative path starts at the repo root. The backend never runs `cargo run`. |
| `SLOP_PROJECTS` | `.` | The projects: folders with a `slop.toml`, relative to the repo, separated by commas. The first one is the default. |
| `SLOP_AGENT` | `claude` | Name of the agent adapter in `server/agents/registry.mjs`. |
| `SLOP_AGENT_BIN`, `SLOP_AGENT_MODEL` | none | Program and model of the agent CLI. |
| `SLOP_TURN_TIMEOUT_MS` | 30 minutes | Longest agent turn. Then the backend kills it. |

## Agent

The backend runs an agent CLI as a child process, one turn per chat message. It calls no vendor SDK.

- The agent gets no built-in tool and no shell. It gets only the `slop mcp` tools that `app-skills/slop-pipeline/tools.json` lists, and the skills in `app-skills/` as its system prompt.
- Each project has its own session: its own conversation, its own empty working folder and its own MCP config for its `slop.toml`. A session starts with the first message of its project.
- The agent process gets only an allowlist of environment variables. Other secrets of the backend stay out.
- One adapter exists, `claude`. To add an agent CLI, write a factory that returns `command()` and `parseLine()` and register it in `server/agents/registry.mjs`.

The browser sends these messages over `/ws`. `project` is a project id from `/api/status`. Without it the message goes to the default project.

| Message | Effect |
| --- | --- |
| `{ "type": "chat", "text": "...", "project": "." }` | Starts a turn. The reply comes at once. The turn arrives as `{ "type": "agent", "project", "event" }` messages, up to `turn_end`. |
| `{ "type": "cancel", "project": "." }` | Ends the running turn. |
| `{ "type": "reset", "project": "." }` | Ends the running turn and forgets the conversation of this project. Other projects keep theirs. |

`node app/scripts/smoke-chat.mjs "<launch link>" "hello"` sends one message to a running backend and prints the events. A turn of a real agent spends tokens of your account.

## Files

| Path | Content |
| --- | --- |
| `server/main.mjs` | Entry point. |
| `server/http.mjs` | HTTP and WebSocket server: Host, Origin and token checks, the launch link. |
| `server/hub.mjs` | Routes WebSocket messages to their handlers and sends events to every browser. |
| `server/config.mjs` | Environment, the projects, the `slop` binary, the MCP config, the agent's tools and prompt. |
| `server/agents/` | The adapter registry, the one adapter, the session of one chat and the pool with one session per project. |
| `server/lines.mjs` | Splits a stream into lines. |
| `public/` | The page. A placeholder until the stage rail lands (#40). |
