// Proof wrapper for the controller node (version 2).
//
// Proves the one-step safety property directly on the `controller` module that
// `slop gen` turns into firmware/controller/components/logic/logic.c:
// the pump output is on only when both readings have arrived, both are fresh
// within SAFE_FRESH_MS on the controller clock, the tank reading is below
// SAFE_TANK_MAX, and the cistern reading is above SAFE_CISTERN_MIN.
//
// Keep in step with controller_proof_v1.qnt (only the import differs).
module controller_proof {
  import controller as C from "./controller_v2"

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
  // Each action binds only the inputs that controller::step actually reads,
  // avoiding both Bool.oneOf() (lean-smt `cannot translate Type`) and unused
  // nondet binders (Lean metavariables in Veil action elaboration).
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
