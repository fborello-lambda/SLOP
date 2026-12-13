import type { Mode } from "@/lib/sim";

/** One moment of a run: the inputs, and where each revision is with them. */
export interface TraceRow {
  t: string;
  light: number;
  temp: number;
  key: boolean;
  a: [Mode, string];
  b: [Mode, string];
  /** The two revisions part here: Rev A goes wrong, Rev B does what the spec says. */
  bad?: boolean;
}

export interface Trace { name: string; rows: TraceRow[] }

/** The same inputs fed to both revisions. The last row of each run is where they part. */
export const TRACES: Trace[] = [
  {
    name: "Hot at night",
    rows: [
      { t: "18:10", light: 2850, temp: 24, key: false, a: ["Idle", "buzzer off"], b: ["Idle", "buzzer off"] },
      { t: "21:30", light: 125, temp: 24, key: false, a: ["Night", "buzzer off"], b: ["Night", "buzzer off"] },
      { t: "02:13", light: 125, temp: 71, key: false, a: ["Night", "buzzer off"], b: ["Alarm", "buzzer on"], bad: true },
    ],
  },
  {
    name: "Key after an alarm",
    rows: [
      { t: "14:05", light: 2900, temp: 64, key: false, a: ["Alarm", "buzzer on"], b: ["Alarm", "buzzer on"] },
      { t: "14:09", light: 2900, temp: 31, key: false, a: ["Alarm", "buzzer on"], b: ["Alarm", "buzzer on"] },
      { t: "14:10", light: 2900, temp: 31, key: true, a: ["Alarm", "buzzer on"], b: ["Idle", "buzzer off"], bad: true },
    ],
  },
];
