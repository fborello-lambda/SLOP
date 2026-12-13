// Illustration only: a browser model of the button counter for visitors, written by hand. Not generated SLOP logic.

export type Rev = "A" | "B";
export type Level = 0 | 1;

/** What a real switch does on one press: the contact bounces before it settles. Each step is [ms, level]. */
export const PRESS: [number, Level][] = [[0, 1], [2, 0], [3, 1], [4, 0]];

/** Rev B counts a press once the line stays low this long. */
export const DEBOUNCE_MS = 20;

/** The falling edges in a trace, in ms. */
export const falls = (trace: [number, Level][]) =>
  trace.filter(([, level], i) => i > 0 && level === 0 && trace[i - 1][1] === 1).map(([ms]) => ms);

/** When each revision adds one to the count, in ms after the press starts. */
export function counts(rev: Rev, trace = PRESS): number[] {
  // Rev A, as written by hand: an interrupt on every falling edge
  if (rev === "A") return falls(trace);
  // Rev B, the behaviour the spec states: one count, after the line settles low
  const [lastMs, level] = trace[trace.length - 1];
  return level === 0 ? [lastMs + DEBOUNCE_MS] : [];
}
