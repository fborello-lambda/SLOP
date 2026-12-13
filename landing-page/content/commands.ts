// The slop commands the pipeline section lists, and whether each one runs in this repo today.
// Set `runs` to true in the pull request that lands the command. A test refuses `runs: true`
// while the module that holds the command is missing.

export type Stage = "Spec" | "Logic" | "Observe" | "Prove";

export interface Command {
  stage: Stage;
  /** The command as the visitor types it. */
  cmd: string;
  /** A flag kept on one line with its value. */
  flag?: string;
  /** Added to the chip, for example "beta". */
  note?: string;
  runs: boolean;
  /** Where the command lives, from the repo root. */
  module: string;
}

export const COMMANDS: Command[] = [
  { stage: "Spec", cmd: "slop check", runs: false, module: "cli/src/quint.rs" },
  { stage: "Spec", cmd: "slop trace", runs: false, module: "cli/src/quint.rs" },
  { stage: "Spec", cmd: "slop prove", note: "beta", runs: false, module: "cli/src/prove.rs" },
  { stage: "Spec", cmd: "slop mcp", runs: false, module: "cli/src/mcp/mod.rs" },
  { stage: "Logic", cmd: "slop gen", runs: false, module: "cli/src/generate" },
  { stage: "Logic", cmd: "slop hw check <node>", runs: false, module: "cli/src/hw.rs" },
  { stage: "Logic", cmd: "slop build <node>", runs: false, module: "cli/src/build.rs" },
  { stage: "Logic", cmd: "slop emu <node>", runs: false, module: "cli/src/emu.rs" },
  { stage: "Observe", cmd: "slop replay host <trace>", flag: "--node <node>", runs: false, module: "cli/src/replay" },
  { stage: "Observe", cmd: "slop larp <trace>", flag: "--bench <port>", runs: false, module: "cli/src/larp" },
  { stage: "Prove", cmd: "slop report sign", flag: "--node <node>", runs: false, module: "cli/src/report.rs" },
  { stage: "Prove", cmd: "slop report verify", runs: false, module: "cli/src/report.rs" },
  { stage: "Prove", cmd: "slop ota <node>", flag: "--port <port>", runs: false, module: "cli/src/ota.rs" },
];

/** The text of the chip next to a command. */
export const chip = (c: Command): string => [c.runs ? "runs today" : "planned", c.note].filter(Boolean).join(", ");

export const runs = (cmd: string): boolean => COMMANDS.some((c) => c.cmd === cmd && c.runs);
