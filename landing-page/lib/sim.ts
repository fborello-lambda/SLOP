// Illustration only: a browser model of the bench for visitors, written by hand. Not generated SLOP logic.

export type Mode = "Idle" | "Night" | "Alarm";
export type Rev = "A" | "B";
export interface Inputs { light: number; temp: number; key: boolean }
export interface Outputs { led: Mode; strip: boolean; buzzer: boolean }

export const DARK = 300; // light below this: Night
export const BRIGHT = 350; // light above this: back to Idle
export const HOT = 60; // temp above this: Alarm

/** Rev A, the hand-written switch. Two transitions are missing on purpose. */
export function stepA(mode: Mode, i: Inputs): Mode {
  switch (mode) {
    case "Idle":
      if (i.temp > HOT) return "Alarm";
      if (i.light < DARK) return "Night";
      return "Idle";
    case "Night":
      return i.light > BRIGHT ? "Idle" : "Night"; // never looks at temp
    default:
      return "Alarm"; // never looks at the key
  }
}

/** Rev B, the behaviour the spec states: temperature first, in every mode. */
export function stepB(mode: Mode, i: Inputs): Mode {
  if (i.temp > HOT) return "Alarm";
  if (mode === "Alarm") return i.key ? "Idle" : "Alarm";
  if (mode === "Night") return i.light > BRIGHT ? "Idle" : "Night";
  return i.light < DARK ? "Night" : "Idle";
}

export const step: Record<Rev, (mode: Mode, i: Inputs) => Mode> = { A: stepA, B: stepB };

export const outputs = (mode: Mode, i: Inputs): Outputs => ({ led: mode, strip: i.light < DARK, buzzer: mode === "Alarm" });

/** The invariant from system.qnt: temp_now > 60 implies out.buzzer. */
export const safe = (mode: Mode, i: Inputs): boolean => !(i.temp > HOT) || outputs(mode, i).buzzer;
