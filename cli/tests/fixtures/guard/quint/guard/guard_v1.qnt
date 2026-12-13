// Blade guard logic, v1: runs the blade on every command, door or not.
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
    val mode = if (i.cmd == Run) Spinning else Stopped
    { state: { mode: mode }, out: { spin: mode == Spinning } }
  }
}
