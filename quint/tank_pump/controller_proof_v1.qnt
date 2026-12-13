// Proof wrapper for the controller node (version 1).
//
// Same property as controller_proof_v2.qnt, against controller_v1.qnt.
// Version 1 lacks the freshness check, so Veil must reject `pump_fresh`.
module controller_proof {
  import controller as C from "./controller_v1"

  // Requirement thresholds: SAFE_FRESH_MS and SAFE_CISTERN_MIN as in
  // system_common.qnt, SAFE_TANK_MAX as plant::TANK_MAX. This wrapper also
  // requires a fresh cistern reading, which the system `pump_fresh` omits.
  pure val SAFE_FRESH_MS = 3000
  pure val SAFE_TANK_MAX = 900
  pure val SAFE_CISTERN_MIN = 100

  var state: C::State
  var now_ms: int
  var pump: bool

  action init = all {
    state' = C::init,
    now_ms' = 0,
    pump' = false,
  }

  action apply_input(dt: int, tank_msg: bool, tank: int, cistern_msg: bool, cistern: int): bool = {
    val next_now = now_ms + dt
    val r = C::step(state, {
      now_ms: next_now,
      tank_msg: tank_msg,
      tank: tank,
      cistern_msg: cistern_msg,
      cistern: cistern,
    })
    all {
      dt >= 0,
      state' = r.state,
      now_ms' = next_now,
      pump' = r.out.pump,
    }
  }

  // Exhaustive case split over (tank_msg, cistern_msg) in Bool x Bool.
  action tick_only = {
    nondet dt = Int.oneOf()
    apply_input(dt, false, 0, false, 0)
  }

  action tank_arrival = {
    nondet dt = Int.oneOf()
    nondet tank = Int.oneOf()
    apply_input(dt, true, tank, false, 0)
  }

  action cistern_arrival = {
    nondet dt = Int.oneOf()
    nondet cistern = Int.oneOf()
    apply_input(dt, false, 0, true, cistern)
  }

  action both_arrivals = {
    nondet dt = Int.oneOf()
    nondet tank = Int.oneOf()
    nondet cistern = Int.oneOf()
    apply_input(dt, true, tank, true, cistern)
  }

  action step = any {
    tick_only,
    tank_arrival,
    cistern_arrival,
    both_arrivals,
  }

  // The pump is on only if both readings are fresh, the tank reading is below
  // the overflow line, and the cistern reading is above the minimum.
  val pump_fresh =
    pump implies all {
      state.has_tank,
      now_ms - state.tank_at_ms <= SAFE_FRESH_MS,
      state.tank < SAFE_TANK_MAX,
      state.has_cistern,
      now_ms - state.cistern_at_ms <= SAFE_FRESH_MS,
      state.cistern > SAFE_CISTERN_MIN,
    }
}
