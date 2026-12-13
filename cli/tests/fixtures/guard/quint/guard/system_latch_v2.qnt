// System: blade guard v2, where the operator command is a latched system
// variable. `command` binds a `nondet cmd` that hides the variable `cmd`;
// `tick` passes the variable to the guard and clears it. So replay must read
// `cmd` as the variable before the tick, not as a pick or after the tick.
module system {
  import guard as G from "./guard_v2"
  import motor as M from "./motor"

  pure val TICK_MS = 100

  var now_ms: int
  var guard: G::State
  var spin: bool
  var motor: M::State
  var door: G::Door
  var cmd: G::Cmd

  action init = all {
    now_ms' = 0, guard' = G::init, spin' = false, motor' = M::init, door' = G::Closed,
    cmd' = G::Halt,
  }

  action latch(c: G::Cmd): bool = all {
    cmd' = c,
    now_ms' = now_ms, guard' = guard, spin' = spin, motor' = motor, door' = door,
  }

  action command = {
    nondet cmd = Set(G::Run, G::Halt).oneOf()
    latch(cmd)
  }

  action tick = {
    val t = now_ms + TICK_MS
    val r = G::step(guard, { now_ms: t, door: door, cmd: cmd })
    all {
      now_ms' = t, guard' = r.state, spin' = r.out.spin, door' = door, cmd' = G::Halt,
      motor' = M::step(motor, { spin: r.out.spin }).state,
    }
  }

  action open_door = all {
    door == G::Closed, not(spin), door' = G::Open,
    now_ms' = now_ms, guard' = guard, spin' = spin, motor' = motor, cmd' = cmd,
  }

  action close_door = all {
    door == G::Open, door' = G::Closed,
    now_ms' = now_ms, guard' = guard, spin' = spin, motor' = motor, cmd' = cmd,
  }

  action step = any { command, tick, open_door, close_door }

  val safe = not(door == G::Open and spin)
}
