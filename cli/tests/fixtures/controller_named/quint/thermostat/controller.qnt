// Controller logic: the thermostat heater v1 under the node name `controller`.
module controller {
  type Mode = Off | Heating
  type State = { mode: Mode, temp: int }
  type Input = { now_ms: int, has_temp: bool, temp: int }
  type Output = { heat: bool }

  pure val TEMP_LOW = 18
  pure val TEMP_HIGH = 22

  pure val init: State = { mode: Off, temp: 20 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val temp = if (i.has_temp) i.temp else s.temp
    val mode = match s.mode {
      | Off => if (temp < TEMP_LOW) Heating else Off
      | Heating => if (temp >= TEMP_HIGH) Off else Heating
    }
    { state: { mode: mode, temp: temp }, out: { heat: mode == Heating } }
  }
}
