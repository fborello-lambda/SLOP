// Geofence logic, v2: a breach commands the return home.
module fence {
  type Mode = Hold | Home
  type State = { mode: Mode }
  type Input = { now_ms: int, breach: bool }
  type Output = { home: bool }

  pure val init: State = { mode: Hold }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val mode = if (i.breach) Home else Hold
    { state: { mode: mode }, out: { home: mode == Home } }
  }
}
