// Recorded output of Quint 0.35.0, trimmed. The page replays it. Nothing runs in the browser.

/** One printed line and how it is inked: the command, a failure, a pass, or plain. */
export type OutputLine = ["" | "cmd" | "bad-t" | "ok-t", string];

export interface Check {
  /** The tab that shows this check. */
  tab: string;
  model: string;
  lines: OutputLine[];
  /** What a screen reader hears once the output is printed. */
  summary: string;
}

const COMMAND: OutputLine = ["cmd", "$ quint run system.qnt --invariant=safe --max-samples=10000"];

export const CHECKS: Check[] = [
  {
    tab: "Check Rev A",
    model: "main.c, retyped in Quint by hand",
    lines: [
      COMMAND,
      ["", "An example execution:"],
      ["", ""],
      ["", "[State 0] { out: { buzzer: false, led: Idle, strip: false },"],
      ["", "            s: { mode: Idle }, temp_now: 20 }"],
      ["", "[State 1] { out: { buzzer: false, led: Idle, strip: false },"],
      ["", "            s: { mode: Idle }, temp_now: 60 }"],
      ["", "[State 2] { out: { buzzer: false, led: Night, strip: true },"],
      ["", "            s: { mode: Night }, temp_now: 60 }"],
      ["bad-t", "[State 3] { out: { buzzer: false, led: Night, strip: true },"],
      ["bad-t", "            s: { mode: Night }, temp_now: 61 }"],
      ["", ""],
      ["bad-t", "[violation] Found an issue (69ms at 101 traces/second)."],
      ["bad-t", "  ❌ safe"],
      ["", "Use --seed=0x709 --backend=rust to reproduce."],
      ["bad-t", "error: Invariant violated"],
    ],
    summary: "Rev A: invariant safe violated after four states. Night mode at 61 degrees with the buzzer off.",
  },
  {
    tab: "Check the spec",
    model: "controller.qnt",
    lines: [
      COMMAND,
      ["", ""],
      ["ok-t", "[ok] No violation found (5744ms at 1741 traces/second)."],
      ["ok-t", "Checked invariants: safe"],
      ["", "Trace length statistics: max=101, min=101, average=101.00"],
      ["", "Use --seed=0x2dc595 --backend=rust to reproduce."],
    ],
    summary: "The spec: no violation found in 10,000 runs. Checked invariant: safe.",
  },
];
