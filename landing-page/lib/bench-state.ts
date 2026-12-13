// The state of the bench in the hero: the inputs, the firmware revision and its mode,
// plus what the page remembers about the visit so the strip under the drawing can say the next step.

import { DARK, HOT, outputs, step } from "./sim.ts";
import type { Mode, Outputs, Rev } from "./sim.ts";

export interface BenchState {
  light: number;
  temp: number;
  key: boolean;
  rev: Rev;
  mode: Mode;
  /** The key was pressed while Rev A sat in Alarm, cooled down. */
  keyTried: boolean;
  /** Rev B left Alarm through the key. */
  cleared: boolean;
  /** Rev A sat in Night while it was hot. */
  missed: boolean;
  /** Clock label while the recorded run replays. Empty when the visitor drives the bench. */
  time: string;
  /** What the recorded run says about a moment where nothing is wrong. */
  note: string;
  /** The recorded run is still playing. Nothing is offered until it ends. */
  playing: boolean;
}

export const START: BenchState = {
  light: 2850, temp: 24, key: false, rev: "A", mode: "Idle",
  keyTried: false, cleared: false, missed: false, time: "", note: "", playing: false,
};

/** The light level of the recorded night. */
export const NIGHT_LIGHT = 125;

export type BenchAction =
  | { type: "tick" }
  | { type: "set"; patch: Partial<BenchState> }
  | { type: "keyUp" };

/** One step of the firmware under test, and the notes the page keeps about it. */
export function advance(s: BenchState): BenchState {
  const mode = step[s.rev](s.mode, s);
  let { keyTried, cleared, missed } = s;
  if (mode !== "Alarm" || s.temp > HOT) keyTried = false;
  if (s.rev === "A" && mode === "Alarm" && s.temp <= HOT && s.key) keyTried = true;
  if (s.rev === "B" && s.mode === "Alarm" && mode !== "Alarm") cleared = true;
  if (mode === "Alarm") cleared = false;
  if (s.rev === "A" && mode === "Night" && s.temp > HOT) missed = true;
  if (s.rev !== "A" || mode !== "Night") missed = false;
  if (mode === s.mode && keyTried === s.keyTried && cleared === s.cleared && missed === s.missed) return s;
  return { ...s, mode, keyTried, cleared, missed };
}

const same = (a: BenchState, b: BenchState) =>
  (Object.keys(a) as (keyof BenchState)[]).every((k) => a[k] === b[k]);

/** Every action is followed by one step, so the drawing answers an input at once. */
export function reduce(s: BenchState, action: BenchAction): BenchState {
  if (action.type === "keyUp" && !s.key) return s;
  const patch = action.type === "set" ? action.patch : action.type === "keyUp" ? { key: false } : null;
  const next = advance(patch ? { ...s, ...patch } : s);
  return same(next, s) ? s : next;
}

export type Tone = "" | "bad" | "good";

/** What the strip under the drawing says. The lead sentence is what a screen reader hears. */
export interface Coach { tone: Tone; lead: string; rest: string }

export function coach(s: BenchState): Coach {
  const t = `${s.temp} °C`;
  const at = s.time ? `${s.time}. ` : "";
  const say = (tone: Tone, lead: string, rest: string): Coach => ({ tone, lead, rest });
  if (s.rev === "A") {
    if (s.mode === "Night" && s.temp > HOT)
      return say("bad", `${at}Dark, ${t}, and the buzzer is silent.`, "In Night, main.c checks only the light.");
    if (s.mode === "Alarm" && s.keyTried)
      return say("bad", `${at}${t}, key pressed, still in Alarm.`, "main.c never reads the key. Only a reboot clears it.");
    if (s.mode === "Alarm" && s.temp > HOT && s.light < DARK)
      return say("", "Alarm, because a restart begins in Idle.", "Only Idle checks the heat. Now cool it, then press the key.");
    if (s.mode === "Alarm" && s.temp > HOT)
      return s.time
        ? say("", `${at}${t}, and the buzzer sounds.`, s.note)
        : say("", "Alarm, reached from Idle.", "Now cool it below 60 °C, then press the key.");
    if (s.mode === "Alarm") return say("", `${at}Cooled to ${t}.`, s.time ? s.note : "Press the key to clear the alarm.");
    if (s.mode === "Night" && s.missed)
      return say("", `Cooled to ${t}. The buzzer never sounded.`, "Rev A sat in Night the whole time.");
    if (s.mode === "Night") return say("", `${at}Night mode, strip on.`, s.time ? s.note : "Now heat it above 60 °C.");
    if (s.light < DARK) return say("", "It is getting dark.", "Below 300 is night.");
    return say("", `${at}Daylight, ${t}.`, s.time ? s.note : "Rev A passes the obvious tests. Make it dark, then hot.");
  }
  if (s.mode === "Alarm" && s.temp > HOT)
    return say("good", `Alarm at ${t}${s.light < DARK ? ", even in the dark" : ""}.`, "Rev B checks heat first. Now cool it and press the key.");
  if (s.mode === "Alarm") return say("", `Cooled to ${t}.`, "Press the key to clear the alarm.");
  if (s.cleared) return say("good", "Cleared.", "Same wiring, same inputs. Only the logic changed.");
  if (s.mode === "Night") return say("", "Rev B, Night mode.", "Heat it above 60 °C.");
  return say("", "Rev B follows the spec.", "Try to break it: make it dark, then hot.");
}

/** Everything the drawing, the strip and the controls show, worked out from the state. */
export interface BenchView extends BenchState {
  out: Outputs;
  /** Rev A in Night while hot: the buzzer that should be sounding. */
  bug1: boolean;
  /** Rev A in Alarm, cooled, key pressed: the key nobody reads. */
  bug2: boolean;
  coach: Coach;
  /** Offer the same inputs on Rev B. */
  offer: boolean;
  /** Rev B did what Rev A did not: point at the state machine. */
  solved: boolean;
}

export function view(s: BenchState): BenchView {
  const bug1 = s.rev === "A" && s.mode === "Night" && s.temp > HOT;
  const bug2 = s.rev === "A" && s.mode === "Alarm" && s.keyTried;
  const c = coach(s);
  return { ...s, out: outputs(s.mode, s), bug1, bug2, coach: c, offer: !s.playing && (bug1 || bug2 || s.missed), solved: s.rev === "B" && c.tone === "good" };
}
