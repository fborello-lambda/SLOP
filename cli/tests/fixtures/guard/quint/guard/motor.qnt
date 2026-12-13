// Physical model of the blade motor. The bench runs it.
module motor {
  type State = { rpm: int }
  type Input = { spin: bool }
  type Output = { rpm: int }

  pure val init: State = { rpm: 0 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val rpm = if (i.spin) 3000 else 0
    { state: { rpm: rpm }, out: { rpm: rpm } }
  }
}
