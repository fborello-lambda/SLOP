// Controller node (ESP32-S3 touch screen, node id 3), version 2.
//
// The controller runs the pump from the tank and cistern readings.
// Version 2 adds the freshness rule: a reading older than FRESH_MS counts as
// lost, and the pump stops. Messages carry no timestamp, so the age of a
// reading is the time since it arrived, on the controller's own clock.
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
    tank_fresh: bool,
    cistern_fresh: bool,
  }

  // Start the pump below this tank reading.
  pure val TANK_ON = 500
  // Stop the pump at or above this tank reading. The overflow line is 900.
  // The 150 permille left above TANK_OFF is 7.5 s of filling at 20 permille/s.
  // The worst case needs about 5.8 s: 3.1 s freshness at tick resolution,
  // 2 s reorder hold of the last LEVEL, 0.1 s SIM age, 0.6 s for PUMP_CMD
  // to reach the relay. A reorder can also swap in an older LEVEL, one
  // period (1 s, 20 permille) behind the latest one. That costs 20 permille
  // of the 150, which leaves 130, or 6.5 s.
  // If the controller dies instead of sending OFF, the plant relay timeout
  // (1 s) replaces the 0.6 s PUMP_CMD path, about 1 s more. The worst case
  // of `pnpm run sweep:relay` (quint/tank_pump/relay_sweep.mjs) is tank 839,
  // 61 permille under the line. stackedFaultsStopPumpTest pins it.
  pure val TANK_OFF = 750
  // Run the pump only while the cistern reading is above this.
  pure val CISTERN_MIN = 150
  // A reading older than this is lost.
  pure val FRESH_MS = 3000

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
    val tank_fresh = r.has_tank and i.now_ms - r.tank_at_ms <= FRESH_MS
    val cistern_fresh = r.has_cistern and i.now_ms - r.cistern_at_ms <= FRESH_MS
    val fresh = tank_fresh and cistern_fresh
    val tank_ok = match r.mode {
      | Off => r.tank < TANK_ON
      | On => r.tank < TANK_OFF
    }
    val pump_on = fresh and tank_ok and r.cistern > CISTERN_MIN
    val after = { ...r, mode: if (pump_on) On else Off }
    { state: after, out: { pump: pump_on, tank_fresh: tank_fresh, cistern_fresh: cistern_fresh } }
}
