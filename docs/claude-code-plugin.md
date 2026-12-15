# Using SLOP with Claude Code and MCP

You can install SLOP directly as a Claude Code plugin (exposing the `slop mcp`
server and all skills in `app-skills/` with zero manual JSON editing), or connect
`slop mcp` to any MCP-compatible coding agent.

## 1. Install prerequisites

1. **Install the `slop` CLI** (Rust 1.94+):

   ```sh
   cargo install --git https://github.com/slopfirst/SLOP slop
   ```

   Or from a local clone of this repo:

   ```sh
   cargo install --path cli
   ```

2. **Install Quint 0.35.0** (Node 24+):

   ```sh
   npm install -g @informalsystems/quint@0.35.0
   ```

   `slop` finds Quint via the `QUINT` environment variable, then
   `node_modules/.bin/quint` (walking up from the project root), then `PATH`.

## 2. Install the Claude Code plugin

Add the SLOP marketplace and install the plugin:

```sh
claude plugin marketplace add slopfirst/SLOP
claude plugin install slop@slop
```

This wires:
- **MCP server** (`.mcp.json`): runs `slop mcp` over stdio in your active
  repository's working directory, exposing `check`, `trace`, `generate`,
  `generate_check`, `build`, `replay_host`, `report_sign`, `report_verify`
  and `ask_user`. `devices` and `larp` exist as stubs that answer "not
  available yet", because `slop mcp` opens no serial port. There is no MCP
  tool for `prove`, `hw check`, `emu` or `ota`: run them with the `slop` CLI.
- **Skills** (`app-skills/`): `slop-pipeline`, `slop-audit`, `quint-spec`,
  `safety-questions`, and `hardware-intake` (referenced directly from
  `app-skills/` with no duplicated files).

### Alternative: standalone MCP (any MCP client)

If you only want the MCP server without the plugin wrapper:

```sh
claude mcp add slop -- slop mcp
```

Or add the contents of [`.mcp.json`](../.mcp.json) to your client's MCP
configuration.

## 3. Quickstart in an external repository

In any repository that has a `slop.toml` manifest (or while auditing an external
firmware repo using the `slop-audit` skill):

1. Open Claude Code in that repository (`cd /path/to/your-repo && claude`).
2. `slop mcp` requires a `slop.toml` in the working directory or an ancestor
   directory at startup (or pass `--config <path>` when invoking `slop mcp`
   directly). For an audit repo without one yet, create a minimal `slop.toml`
   first using the `slop-audit` skill before starting MCP tools.
3. Ask the agent to check a spec (`check`), produce a counterexample trace
   (`trace`), generate C/Rust logic (`generate` / `generate_check`), or replay a
   trace on the host (`replay_host`).
