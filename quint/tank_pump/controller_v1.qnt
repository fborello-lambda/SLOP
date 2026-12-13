// Controller node (ESP32-S3 touch screen, node id 3), version 1.
//
// The controller runs the pump from the tank and cistern readings.
// BUG (kept on purpose, fixed in controller_v2.qnt): the controller trusts the
// last reading forever. When the tank node stops reporting while the pump
// runs, the controller keeps the pump on and the tank overflows.
//
// Glue calls step once per received LEVEL and once per 100 ms tick, and sends
// `out.pump` as PUMP_CMD after every tick.
module controller {
  type Mode = Off | On

  type State = {
    mode: Mode,
    // Last tank reading, permille, and when it arrived.
    tank: int,
    tank_at_ms: int,
    has_tank: bool,
    // Last cistern reading, permille, and when it arrived.
    cistern: int,
    cistern_at_ms: int,
    has_cistern: bool,
  }

  type Input = {
    now_ms: int,
    // A LEVEL from the tank arrived in this step, with value `tank`.
    tank_msg: bool,
    tank: int,
    // A LEVEL from the cistern arrived in this step, with value `cistern`.
    cistern_msg: bool,
    cistern: int,
  }

  type Output = {
    pump: bool,
    // The tank and cistern readings count as fresh in this step. The screen
    // shows them as LIVE or STALE, so it needs no copy of the rule.
    // In version 1 they only mean a reading has arrived: the stale-reading bug.
    tank_fresh: bool,
    cistern_fresh: bool,
  }

  // Start the pump below this tank reading.
  pure val TANK_ON = 500
  // Stop the pump at or above this tank reading. Same as version 2.
  pure val TANK_OFF = 750
  // Run the pump only while the cistern reading is above this.
  pure val CISTERN_MIN = 150

  pure val init: State = {
    mode: Off,
    tank: 0,
    tank_at_ms: 0,
    has_tank: false,
    cistern: 0,
    cistern_at_ms: 0,
    has_cistern: false,
  }

  pure def step(s: State, i: Input): { state: State, out: Output } =
    val t = if (i.tank_msg) { ...s, tank: i.tank, tank_at_ms: i.now_ms, has_tank: true } else s
    val r = if (i.cistern_msg) { ...t, cistern: i.cistern, cistern_at_ms: i.now_ms, has_cistern: true } else t
    // The bug: any reading counts, however old.
    val tank_fresh = r.has_tank
    val cistern_fresh = r.has_cistern
    val fresh = tank_fresh and cistern_fresh
    val tank_ok = match r.mode {
      | Off => r.tank < TANK_ON
      | On => r.tank < TANK_OFF
    }
    val pump_on = fresh and tank_ok and r.cistern > CISTERN_MIN
    val after = { ...r, mode: if (pump_on) On else Off }
    { state: after, out: { pump: pump_on, tank_fresh: tank_fresh, cistern_fresh: cistern_fresh } }
}
