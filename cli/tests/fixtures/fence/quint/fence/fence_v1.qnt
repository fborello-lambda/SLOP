// Geofence logic, v1: it notes a breach but never commands the return.
// The system spec gives `breach` from a `val` built on the next drone
// state, so replay cannot read it from the trace.
module fence {
  type Mode = Hold | Home
  type State = { mode: Mode }
  type Input = { now_ms: int, breach: bool }
  type Output = { home: bool }

  pure val init: State = { mode: Hold }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val mode = if (i.breach) Home else Hold
    { state: { mode: mode }, out: { home: false } }
  }
}
