// The state of the bench in the hero: the firmware revision, the presses and the count,
// plus what the strip under the drawing says next.

import { counts } from "./sim.ts";
import type { Rev } from "./sim.ts";

/** One tick is 250 ms of page time. */
export const BOOT_TICKS = 4;

export interface BenchState {
  /** Ticks since the page opened. */
  t: number;
  rev: Rev;
  presses: number;
  count: number;
  /** The button is held down. */
  key: boolean;
  /** Ticks until the board runs again after a restart. */
  bootLeft: number;
  /** The recorded press: press the button at this tick. */
  autoAt: number | null;
}

export const START: BenchState = { t: 0, rev: "A", presses: 0, count: 0, key: false, bootLeft: 0, autoAt: null };

export type BenchAction =
  | { type: "tick" }
  | { type: "press" }
  | { type: "release" }
  | { type: "reboot" }
  | { type: "set"; patch: Partial<BenchState> };

/** A press reaches the firmware only while the board runs. */
export function press(s: BenchState): BenchState {
  if (s.key) return s;
  if (s.bootLeft > 0) return { ...s, key: true };
  return { ...s, key: true, presses: s.presses + 1, count: s.count + counts(s.rev).length };
}

export function reduce(s: BenchState, action: BenchAction): BenchState {
  switch (action.type) {
    case "press": return press(s);
    case "release": return { ...s, key: false };
    case "reboot": return { ...s, presses: 0, count: 0, bootLeft: BOOT_TICKS, autoAt: null };
    case "set": return { ...s, ...action.patch };
    case "tick": {
      let next = { ...s, t: s.t + 1, bootLeft: Math.max(0, s.bootLeft - 1) };
      if (next.autoAt !== null && next.t === next.autoAt) next = press(next);
      if (next.autoAt !== null && next.t === next.autoAt + 2) next = { ...next, key: false, autoAt: null };
      return next;
    }
  }
}

export type Tone = "" | "bad" | "good";

/** What the strip under the drawing says. The lead sentence is what a screen reader hears. */
export interface Coach { tone: Tone; lead: string; rest: string }

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

export function coach(s: BenchState): Coach {
  const say = (tone: Tone, lead: string, rest: string): Coach => ({ tone, lead, rest });
  const tally = `${n(s.presses, "press", "presses")}, ${n(s.count, "count", "counts")}.`;
  if (s.bootLeft > 0) return say("", "Restarting.", "The count goes back to 0.");
  if (s.rev === "A") {
    if (s.count > s.presses) return say("bad", tally, "The switch bounced. main.c counts every edge, so each press counts twice.");
    return say("", "Press the button once.", "The rule: one press, one count. Rev A passed all its tests.");
  }
  if (s.presses > 0) return say("good", tally, "Same switch, same bounce. Rev B counts a press only after the line stays low 20 ms.");
  return say("", "Rev B follows the spec.", "Press the button and try to make it count twice.");
}

/** Everything the drawing, the strip and the controls show, worked out from the state. */
export interface BenchView extends BenchState {
  /** The board is restarting. */
  off: boolean;
  /** Rev A counted more than it was pressed. */
  bug: boolean;
  coach: Coach;
  /** Offer the same press on Rev B. */
  offer: boolean;
  /** Rev B kept the rule. */
  solved: boolean;
}

export function view(s: BenchState): BenchView {
  const bug = s.count > s.presses;
  const c = coach(s);
  return { ...s, off: s.bootLeft > 0, bug, coach: c, offer: bug, solved: s.rev === "B" && c.tone === "good" };
}
