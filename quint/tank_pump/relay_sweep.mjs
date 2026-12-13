// Worst-case sweep for the relay timeout. Run: pnpm run sweep:relay
//
// Random simulation rarely hits the worst alignment of stacked faults, so this
// script walks a grid of them in the Quint REPL on system_v2 and prints the
// highest true tank level. It fails if any case breaks `safe` or ends with the
// relay still on.
//
// Each case: start the plant at tank S (cistern 1000), at 1 s turn on F1
// (Delay or Reorder of the controller: the last ON command reaches the relay
// late), optionally kill the tank node at T2 s (the controller keeps the pump
// on until its last tank reading is stale), then kill the controller at T3 s
// (the relay timeout is all that stops the pump). Tank only rises, so the end
// level is the maximum. Drop(Controller) behaves like NodeDown(Controller)
// here, so the grid uses only NodeDown.
//
// It does not prove a bound: it covers the grid below, nothing else. Takes a
// few minutes.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const quint = join(here, "..", "..", "node_modules", ".bin", "quint");
const TANK_MAX = 900;

const cases = [];
for (const f1 of ["Delay(Controller)", "Reorder(Controller)"]) {
  for (let s = 480; s < 500; s++) {
    for (const t2 of [13, 14, 15]) {
      for (const t3 of [t2 + 1, t2 + 2]) cases.push({ f1, s, t2, t3 });
    }
    for (const t3 of [13, 14, 15]) cases.push({ f1, s, t2: null, t3 });
  }
}

const lines = [];
cases.forEach((c, k) => {
  let a = `init.then(set_plant_to(${c.s}, 1000)).then(ticks(10)).then(change_fault(${c.f1}, true, 1))`;
  let t = 1;
  for (const [f, at] of [["NodeDown(Tank)", c.t2], ["NodeDown(Controller)", c.t3]]) {
    if (at === null) continue;
    a += `.then(ticks(${10 * (at - t)})).then(change_fault(${f}, true, 1))`;
    t = at;
  }
  lines.push(`${a}.then(ticks(300))`, `(${k}, plant.tank, safe, relay)`);
});

const r = spawnSync(quint, ["-r", "system_v2.qnt::system"], {
  cwd: here,
  input: lines.join("\n") + "\n",
  encoding: "utf8",
  maxBuffer: 1 << 30,
});
const results = [...r.stdout.matchAll(/\(\s*(\d+),\s*(\d+),\s*(true|false),\s*(true|false)\s*\)/g)].map(
  (m) => ({ ...cases[+m[1]], tank: +m[2], safe: m[3] === "true", relay: m[4] === "true" }),
);
if (results.length !== cases.length) {
  console.error(`expected ${cases.length} results, got ${results.length}`);
  console.error(r.stderr);
  process.exit(1);
}
results.sort((a, b) => b.tank - a.tank);
const fmt = (c) =>
  `${c.f1} start ${c.s}, NodeDown(Tank) at ${c.t2 ?? "-"} s, NodeDown(Controller) at ${c.t3} s: tank ${c.tank}`;
console.log(`${results.length} cases. Highest:`);
results.slice(0, 5).forEach((c) => console.log("  " + fmt(c)));
const bad = results.filter((c) => !c.safe || c.relay || c.tank > TANK_MAX);
bad.forEach((c) => console.error("FAIL " + fmt(c)));
process.exit(bad.length ? 1 : 0);
