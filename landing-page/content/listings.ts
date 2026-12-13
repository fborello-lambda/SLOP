// The two versions of the bench logic shown side by side, with the lines the page marks up.

/** Rev A: the firmware as a person would write it. Lines 15 to 20 are the two gaps. */
export const MAIN_C = `#include "bench.h"

enum { IDLE, NIGHT, ALARM };
static int state = IDLE;

void control_step(void) {
  int light = read_light();
  int temp  = read_temp_c();

  switch (state) {
  case IDLE:
    if (temp > 60) state = ALARM;
    else if (light < 300) state = NIGHT;
    break;
  case NIGHT:
    if (light > 350) state = IDLE;
    break;
  case ALARM:
    // TODO: reset?
    break;
  }

  led_show(state);
  strip_set(light < 300);
  buzzer_set(state == ALARM);
  sleep_ms(250);
}`;

/** The spec. Rev B follows it. */
export const CONTROLLER_QNT = `module controller {
  type Mode = Idle | Night | Alarm
  type State = { mode: Mode }
  type Input = { now_ms: int, light: int,
                 temp_c: int, key: bool }
  type Output = { led: Mode, strip: bool,
                  buzzer: bool }

  pure val init: State = { mode: Idle }

  pure def step(s: State, i: Input)
    : { state: State, out: Output } = {
    val mode =
      if (i.temp_c > 60) Alarm
      else match s.mode {
      | Alarm => if (i.key) Idle
                 else Alarm
      | Night => if (i.light > 350) Idle
                 else Night
      | Idle  => if (i.light < 300) Night
                 else Idle
      }
    { state: { mode: mode },
      out: { led: mode,
             strip: i.light < 300,
             buzzer: mode == Alarm } }
  }
}`;

/** A marked line: red pencil for what is wrong, green ink for what holds. `n` numbers the note it belongs to. */
export interface LineMark { tone: "bad" | "ok"; n?: number }
export type LineMarks = Record<number, LineMark>;

export const MAIN_C_MARKS: LineMarks = {
  15: { tone: "bad", n: 1 }, 16: { tone: "bad" }, 17: { tone: "bad" },
  18: { tone: "bad", n: 2 }, 19: { tone: "bad" }, 20: { tone: "bad" },
};

export const CONTROLLER_QNT_MARKS: LineMarks = {
  14: { tone: "ok", n: 1 }, 16: { tone: "ok", n: 2 }, 17: { tone: "ok" },
};
