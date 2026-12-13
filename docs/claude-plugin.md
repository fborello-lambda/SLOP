# Using SLOP as a Claude Code Plugin

SLOP ships as a Claude Code plugin (`.claude-plugin/plugin.json` + `.mcp.json`) that bundles the `slop mcp` server and all pipeline/audit skills from `app-skills/` (`hardware-intake`, `quint-spec`, `safety-questions`, `slop-pipeline`, `slop-audit`) directly from a single source of truth.

## 1. Install the `slop` CLI and Quint

```sh
# Install the `slop` CLI onto your PATH (requires Rust 1.94+)
cargo install --git https://github.com/fborello-lambda/SLOP slop
# Or from a local clone:
cargo install --path cli

# Ensure Quint (0.35.0) is available on PATH or via QUINT=/path/to/quint
npm install -g @informalsystems/quint@0.35.0
```

## 2. Install the plugin in Claude Code

Inside Claude Code:

```text
/plugin marketplace add fborello-lambda/SLOP
/plugin install slop@slop
```

Or connect only the MCP server directly without the plugin wrapper:

```sh
claude mcp add slop -- slop mcp
```

## 3. Run in any repository

Open Claude Code in any repository that has a `slop.toml` (or pass `--config <file>`).
`slop mcp` resolves the nearest `slop.toml` from the current working directory and locates Quint via `QUINT`, `node_modules/.bin/quint`, or `PATH`, exposing the pipeline tools (`check`, `trace`, `generate`, `generate_check`, `build`, `ask_user`, and future board/report tools) directly to the agent.
