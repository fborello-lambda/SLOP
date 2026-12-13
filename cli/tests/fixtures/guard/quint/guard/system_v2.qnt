// System: blade guard v2, motor and a door. Time moves in 100 ms ticks.
module system {
  import guard as G from "./guard_v2"
  import motor as M from "./motor"

  pure val TICK_MS = 100

  var now_ms: int
  var guard: G::State
  var spin: bool
  var motor: M::State
  var door: G::Door

  action init = all {
    now_ms' = 0, guard' = G::init, spin' = false, motor' = M::init, door' = G::Closed,
  }

  // The operator sends a command each tick. The guard reads the door as it is.
  action tick = {
    nondet cmd = Set(G::Run, G::Halt).oneOf()
    val t = now_ms + TICK_MS
    val r = G::step(guard, { now_ms: t, door: door, cmd: cmd })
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
