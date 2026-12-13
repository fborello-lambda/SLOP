// Plant: the physical tank and cistern, simulated by the bench.
//
// The pump moves water from the cistern into the tank. The bench drives the
// pump with the pump relay. The relay is part of the plant: it follows the last
// PUMP_CMD only while that command is fresh, and it drops out (fail-safe)
// CMD_TIMEOUT_MS after the last PUMP_CMD reached the bench. A stuck relay
// contact (the bench fault stuck_pump) keeps the relay where it is.
// Levels are permille, 0..CAPACITY. Every value stays far inside 32 bits.
// This module becomes firmware/bench/components/plant/plant.c.
module plant {
  type Mode = Idle | Pumping

  type State = {
    mode: Mode,
    tank: int,
    cistern: int,
    // Value of the last PUMP_CMD that reached the bench, while it is fresh.
    // False once it is older than CMD_TIMEOUT_MS.
    cmd_on: bool,
    // When it reached the bench, on the bench clock.
    cmd_at_ms: int,
  }

  type Input = {
    now_ms: int,
    // A PUMP_CMD reached the bench since the last step.
    cmd_msg: bool,
    // Its value, if cmd_msg. The last one wins.
    cmd: bool,
    // The pump relay as it is now, before this step.
    relay: bool,
    // The relay contact is stuck: it keeps its state.
    stuck: bool,
  }

  type Output = {
    tank: int,
    cistern: int,
    // The pump relay after this step: true means the pump runs.
    pump: bool,
  }

  // Full scale of both vessels.
  pure val CAPACITY = 1000
  // Overflow line of the tank. `safe` says the true level stays at or below it.
  pure val TANK_MAX = 900
  // Water the pump moves per step. The system spec steps the plant once per
  // 100 ms tick, so the pump moves 20 permille per second.
  pure val FILL_PER_STEP = 2
  // The relay drops out when no PUMP_CMD reached the bench for longer than
  // this. The controller sends one every 100 ms tick. It must stay longer
  // than the 600 ms gap a 500 ms delay fault opens (the last frame before the
  // fault, then the first delayed one a tick later), so a delay never trips
  // it. It must stay short enough that the water it lets in after the last
  // ON command fits above TANK_OFF of the controller: 20 permille per second.
  // With 1000 ms the worst case of `pnpm run sweep:relay` is tank 839 of 900.
  pure val CMD_TIMEOUT_MS = 1000

  pure val init: State = {
    mode: Idle,
    tank: 500,
    cistern: 500,
    cmd_on: false,
    cmd_at_ms: 0,
  }

  pure def step(s: State, i: Input): { state: State, out: Output } =
    val cmd_at_ms = if (i.cmd_msg) i.now_ms else s.cmd_at_ms
    val fresh = i.now_ms - cmd_at_ms <= CMD_TIMEOUT_MS
    // A stale command is forgotten for good. The boards keep time in a
    // 32-bit int, so after 2^31 ms of silence the age wraps negative and
    // looks fresh again. A forgotten command stays off even then.
    val cmd_on = (if (i.cmd_msg) i.cmd else s.cmd_on) and fresh
    val pump = if (i.stuck) i.relay else cmd_on
    val moved =
      if (not(pump)) 0
      else if (s.cistern < FILL_PER_STEP) s.cistern
      else if (CAPACITY - s.tank < FILL_PER_STEP) CAPACITY - s.tank
      else FILL_PER_STEP
    val after = {
      mode: if (pump) Pumping else Idle,
      tank: s.tank + moved,
      cistern: s.cistern - moved,
      cmd_on: cmd_on,
      cmd_at_ms: cmd_at_ms,
    }
    { state: after, out: { tank: after.tank, cistern: after.cistern, pump: pump } }
}
