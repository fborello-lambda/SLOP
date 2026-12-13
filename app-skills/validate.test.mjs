// Tests for validate.mjs. Run from the repo root: node --test app-skills/validate.test.mjs
// Each test copies app-skills/ to a temp folder, breaks one thing, and expects the validator
// to exit 1 with an `error:` line that names the problem. Only the first run typechecks the
// node template with Quint: that takes seconds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);

// A repo root that has what the validator compares with: an MCP server that serves the tools of
// tools.json, and the spec files that the Quint excerpts name. The real files replace it as they land.
function fullRoot(dir) {
  const root = join(dir, "root");
  const spec = JSON.parse(readFileSync(join(here, "slop-pipeline/tools.json"), "utf8"));
  const tool = (t, text) => `    #[tool(\n        description = "${text}"\n    )]\n    async fn ${t.name}(&self) {}\n`;
  mkdirSync(join(root, "cli/src/mcp"), { recursive: true });
  writeFileSync(join(root, "cli/src/mcp/mod.rs"), spec.tools.map((t) => tool(t, "Works.")).join("") + spec.not_available.map((t) => tool(t, "Not available yet.")).join(""));
  for (const dir of readdirSync(here).filter((d) => existsSync(join(here, d, "SKILL.md")))) {
    const skill = readFileSync(join(here, dir, "SKILL.md"), "utf8");
    for (const [, path, body] of skill.matchAll(/<!-- source: (\S+) -->\n```quint\n([\s\S]*?)```/g)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      appendFileSync(join(root, path), body);
    }
  }
  return root;
}

function run({ breakIt, full = true, typecheck = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "app-skills-"));
  try {
    const skills = join(dir, "app-skills");
    cpSync(here, skills, { recursive: true });
    const root = full ? fullRoot(dir) : repo;
    breakIt?.(skills);
    const env = { ...process.env, QUINT: process.env.QUINT ?? join(repo, "node_modules/.bin/quint") };
    const flags = ["--skills", skills, "--root", root, ...(typecheck ? [] : ["--no-typecheck"])];
    const r = spawnSync(process.execPath, [join(here, "validate.mjs"), ...flags], { encoding: "utf8", env });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectError(r, pattern) {
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, new RegExp(`^error: .*${pattern}`, "m"));
}

function replaceIn(file, from, to) {
  return (skills) => {
    const p = join(skills, file);
    const text = readFileSync(p, "utf8");
    assert.ok(text.includes(from), `${file} holds ${from}`);
    writeFileSync(p, text.replace(from, to));
  };
}

test("the app skills pass against this repo, and against a repo that has every part", () => {
  const real = run({ full: false, typecheck: true });
  assert.equal(real.status, 0, real.out);
  const full = run();
  assert.equal(full.status, 0, full.out);
  assert.doesNotMatch(full.out, /^skip: .* is missing/m, "with every part there, no comparison is skipped");
});

test("a tool name that differs from the MCP server is an error", () => {
  expectError(run({ breakIt: replaceIn("slop-pipeline/tools.json", '"name": "trace"', '"name": "traces"') }), "tools must be the available tools of slop mcp");
  expectError(run({ breakIt: replaceIn("slop-pipeline/tools.json", '"name": "larp"', '"name": "larps"') }), "not_available must be the stub tools of slop mcp");
  // A #[tool] that the parser cannot name must not pass as "no such tool".
  expectError(run({ breakIt: (skills) => appendFileSync(join(skills, "../root/cli/src/mcp/mod.rs"), '    #[tool(description = "x")]\n    fn flash(&self) {}\n') }), "12 #\\[tool\\] attributes, but 11");
  // A stub of the server may not be offered to the agent as a tool that works.
  expectError(
    run({
      breakIt: (skills) => {
        const p = join(skills, "slop-pipeline/tools.json");
        const spec = JSON.parse(readFileSync(p, "utf8"));
        spec.tools.push({ ...spec.not_available.pop(), params: [], does: "Replay on the boards." });
        writeFileSync(p, JSON.stringify(spec));
        appendFileSync(join(skills, "slop-pipeline/SKILL.md"), `\nCall \`${spec.tools.at(-1).name}\`.\n`);
      },
    }),
    "tools must be the available tools of slop mcp",
  );
});

test("a stale Quint excerpt names the differing line", () => {
  expectError(run({ breakIt: replaceIn("quint-spec/SKILL.md", "pure val CMD_TIMEOUT_MS = 1000", "pure val CMD_TIMEOUT_MS = 2000") }), "no longer matches quint/tank_pump/plant.qnt: excerpt line 1");
});

test("a shell block is an error: the chat agent runs no shell", () => {
  expectError(run({ breakIt: (skills) => appendFileSync(join(skills, "quint-spec/SKILL.md"), "\n~~~fish\nslop check\n~~~\n") }), "runs no shell");
});

test("the name of an agent vendor is an error: the skills work for any agent", () => {
  expectError(run({ breakIt: (skills) => appendFileSync(join(skills, "hardware-intake/SKILL.md"), "\nAsk Codex for the board.\n") }), "names an agent vendor or product");
});

test("plugin manifest and .mcp.json reference app-skills and slop mcp without duplicating skills", () => {
  const plugin = JSON.parse(readFileSync(join(repo, ".claude-plugin/plugin.json"), "utf8"));
  const marketplace = JSON.parse(readFileSync(join(repo, ".claude-plugin/marketplace.json"), "utf8"));
  const mcp = JSON.parse(readFileSync(join(repo, ".mcp.json"), "utf8"));

  assert.equal(plugin.name, "slop");
  assert.equal(plugin.skills, "./app-skills");
  assert.equal(plugin.mcpServers, "./.mcp.json");
  assert.equal(existsSync(join(repo, plugin.skills)), true);
  assert.equal(existsSync(join(repo, plugin.mcpServers)), true);
  assert.equal(marketplace.plugins[0].name, "slop");
  assert.equal(marketplace.plugins[0].source, "./");
  assert.deepEqual(mcp.mcpServers.slop, { command: "slop", args: ["mcp"] });
});
