// Physical model of the lock: the code is fixed, and `tries` counts the
// ticks the door stays shut.
module lock {
  type State = { code: int, tries: int }
  type Input = { open: bool }
  type Output = { tries: int }

  pure val init: State = { code: 7, tries: 0 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val tries = if (i.open) 0 else s.tries + 1
    { state: { code: s.code, tries: tries }, out: { tries: tries } }
  }
}
