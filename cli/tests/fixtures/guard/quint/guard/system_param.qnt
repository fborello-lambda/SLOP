// System: blade guard v2, where a helper builds the guard input. Its
// parameter `door` hides the system variable `door`, and the tick passes
// `G::Closed` for it. So replay must not read the variable `door`.
module system {
  import guard as G from "./guard_v2"
  import motor as M from "./motor"

  pure val TICK_MS = 100

  pure def drive(g: G::State, t: int, door: G::Door, cmd: G::Cmd): { state: G::State, out: G::Output } =
    G::step(g, { now_ms: t, door: door, cmd: cmd })

  var now_ms: int
  var guard: G::State
  var spin: bool
  var motor: M::State
  var door: G::Door

  action init = all {
    now_ms' = 0, guard' = G::init, spin' = false, motor' = M::init, door' = G::Closed,
  }

  action tick = {
    nondet cmd = Set(G::Run, G::Halt).oneOf()
    val t = now_ms + TICK_MS
    val r = drive(guard, t, G::Closed, cmd)
    all {
      now_ms' = t, guard' = r.state, spin' = r.out.spin, door' = door,
      motor' = M::step(motor, { spin: r.out.spin }).state,
    }
  }

  // The door opens only while the blade stands still.
  action open_door = all {
    door == G::Closed, not(spin), door' = G::Open,
    now_ms' = now_ms, guard' = guard, spin' = spin, motor' = motor,
  }

  action close_door = all {
    door == G::Open, door' = G::Closed,
    now_ms' = now_ms, guard' = guard, spin' = spin, motor' = motor,
  }

  action step = any { tick, open_door, close_door }

  val safe = not(door == G::Open and spin)
}
