// Heater logic, v2: an implausible reading means a broken sensor, so heat stops.
module heater {
  type Mode = Off | Heating | Fault
  type State = { mode: Mode, temp: int }
  type Input = { now_ms: int, has_temp: bool, temp: int }
  type Output = { heat: bool }

  pure val TEMP_LOW = 18
  pure val TEMP_HIGH = 22
  pure val SENSOR_MIN = -20
  pure val SENSOR_MAX = 60

  pure val init: State = { mode: Off, temp: 20 }

  pure def step(s: State, i: Input): { state: State, out: Output } = {
    val temp = if (i.has_temp) i.temp else s.temp
    val plausible = temp >= SENSOR_MIN and temp <= SENSOR_MAX
    val mode =
      if (not(plausible)) Fault
      else match s.mode {
        | Off => if (temp < TEMP_LOW) Heating else Off
        | Heating => if (temp >= TEMP_HIGH) Off else Heating
        | Fault => Off
      }
    { state: { mode: mode, temp: temp }, out: { heat: mode == Heating } }
  }
}
