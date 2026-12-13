// The healthcare example: the same button, now on a pill dispenser. The code as written, the spec, and the run that breaks the code.

export const DOSE_C = `// runs on every falling edge of the button
void on_press(void) {
  drop_pill();
}

attachInterrupt(BUTTON, on_press, FALLING);`;

export const DOSE_QNT = `// One press gives at most one pill.
val pressed = low_for_ms >= 20

action dispense = all {
  pressed,
  not(gave_for_this_press),
  gave_for_this_press' = true,
}`;

export const DOSE_C_MARKS = { 1: "bad", 6: "bad" } as const;
export const DOSE_QNT_MARKS = { 2: "ok", 6: "ok" } as const;

/** Real recalls of medical devices with the same kind of bug. */
export const DOSE_CASES: { when: string; what: string; src: string; href: string }[] = [
  {
    when: "2006 · Alaris SE infusion pump",
    what: "A key bounce counted one press twice. A nurse typed 4.8 and the pump read 44.8, a 10x overdose. The FDA seized the pumps and about 140,000 units were recalled.",
    src: "FDA recall Z-1484-06",
    href: "https://www.accessdata.fda.gov/scripts/cdrh/cfdocs/cfres/res.cfm?id=47889",
  },
  {
    when: "1985 to 1987 · Therac-25",
    what: "A fast operator edit hit a race in the firmware. The machine gave massive radiation overdoses. Six known accidents, at least three deaths.",
    src: "Leveson, MIT",
    href: "http://sunnyday.mit.edu/papers/therac.pdf",
  },
  {
    when: "2025 · Ivenix infusion pump",
    what: "A rate typed with two leading zeros could freeze the screen. A wrong battery reading could shut the pump down with no alarm. Two serious injuries, Class I recall.",
    src: "FDA recall notice",
    href: "https://www.fda.gov/medical-devices/medical-device-recalls-and-early-alerts/fresenius-kabi-usa-llc-recalls-ivenix-infusion-pump-lvp-software-anomalies-have-potential-cause",
  },
];
