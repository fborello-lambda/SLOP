// Physical model of the drone: it drifts out, or flies home to 0.
module drone {
  type State = { pos: int }
  type Input = { drift: int, home: bool }
  type Output = { pos: int }

  pure val init: State = { pos: 0 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val pos = if (i.home) 0 else s.pos + i.drift
    { state: { pos: pos }, out: { pos: pos } }
  }
}
