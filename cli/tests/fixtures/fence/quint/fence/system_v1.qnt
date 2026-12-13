// System: geofence v1 and the drone. Time moves in 100 ms ticks.
// The shape of the ArduPilot fence audit (issue 109): `d` is the next
// drone state from another module's step, `outside` is a `val` built on
// it, and the fence input `breach` is an expression of that `val`. The
// trace action is `step`, which only names `tick`.
module system {
  import fence as F from "./fence_v1"
  import drone as D from "./drone"

  pure val TICK_MS = 100
  pure val LIMIT = 3

  var now_ms: int
  var fence: F::State
  var home: bool
  var drone: D::State

  action init = all {
    now_ms' = 0, fence' = F::init, home' = false, drone' = D::init,
  }

  action tick = {
    nondet drift = 0.to(2).oneOf()
    val t = now_ms + TICK_MS
    val d = D::step(drone, { drift: drift, home: home }).state
    val outside = d.pos > LIMIT
    val r = F::step(fence, { now_ms: t, breach: outside and not(home) })
    all { now_ms' = t, fence' = r.state, home' = r.out.home, drone' = d }
  }

  action step = tick

  val safe = drone.pos <= LIMIT + 2
}
