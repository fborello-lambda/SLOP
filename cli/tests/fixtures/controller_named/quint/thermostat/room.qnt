// Physical model of the room. The bench runs it.
module room {
  type State = { temp: int }
  type Input = { heat: bool }
  type Output = { temp: int }

  pure val HEAT_GAIN = 2
  pure val LOSS = 1
  pure val OUTSIDE = 10

  pure val init: State = { temp: 20 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val temp =
      if (i.heat) s.temp + HEAT_GAIN
      else if (s.temp > OUTSIDE) s.temp - LOSS
      else s.temp
    { state: { temp: temp }, out: { temp: temp } }
  }
}
