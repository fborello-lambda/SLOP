// Blade guard logic, v2: an open door stops the blade, whatever the command.
// The system spec gives `door` from a system variable and `cmd` from a
// nondet pick, so replay must read both from the trace.
module guard {
  type Mode = Stopped | Spinning
  type Door = Open | Closed
  type Cmd = Run | Halt
  type State = { mode: Mode }
  type Input = { now_ms: int, door: Door, cmd: Cmd }
  type Output = { spin: bool }

  pure val init: State = { mode: Stopped }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val mode = if (i.door == Open) Stopped else if (i.cmd == Run) Spinning else Stopped
    { state: { mode: mode }, out: { spin: mode == Spinning } }
  }
}
