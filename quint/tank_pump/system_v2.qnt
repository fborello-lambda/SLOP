// Tank and pump system, version 2: the controller with the 3 s freshness rule.
// Thin wrapper over system_common.qnt that selects controller_v2.
module system {
  import controller as C from "./controller_v2"
  import plant as P from "./plant"
  import network.* from "./network"
  import system_common.* from "./system_common"

  action init = init_with(C::init)
  action tick = tick_with(C::step)

  action step = any {
    set_plant,
    tick,
    fault_on,
    fault_off,
  }

  // Helpers for tests and relay_sweep.mjs.
  action ticks(n: int): bool = n.reps(_ => tick)
  action pumping_at_1s: bool = pumping_at_1s_with(C::init, C::step)

  // ---------- shared behavioral tests ----------

  run setPlantTest = check_set_plant(C::init)
  run tickStartsPumpTest = check_tick_starts_pump(C::init, C::step)
  run tickNeedsSetPlantTest = check_tick_needs_set_plant(C::init, C::step)
  run fullTankStaysOffTest = check_full_tank_stays_off(C::init, C::step)
  run lowCisternStaysOffTest = check_low_cistern_stays_off(C::init, C::step)
  run fillStopsAtThresholdTest = check_fill_stops_at_threshold(C::init, C::step, C::TANK_OFF)
  run faultOnOffTest = check_fault_on_off(C::init, C::step)
  run faultNeedsWholeSecondTest = check_fault_needs_whole_second(C::init, C::step)
  run faultBudgetTest = check_fault_budget(C::init, C::step)
  run delayedLevelTest = check_delayed_level(C::init, C::step)
  run powerCutRestartsNodeTest = check_power_cut_restarts_tank(C::init, C::step)
  run powerCutRestartsCisternTest = check_power_cut_restarts_cistern(C::init, C::step)
  run stuckPumpTest = check_stuck_pump(C::init, C::step, C::TANK_OFF)
  run nondetWrappersTest = check_nondet_wrappers(C::init, C::step)
  run nondetFaultOffNeedsFaultTest = check_nondet_fault_off_needs_fault(C::init)
  run faultClearedEndsExemptionTest = check_fault_cleared_ends_exemption(C::init, C::step)
  run overflowInProgressStaysExemptTest = check_overflow_in_progress_stays_exempt(C::init, C::step)
  run controllerDownStopsPumpTest = check_controller_down_stops_pump(C::init, C::step)
  run controllerDropStopsPumpTest = check_controller_drop_stops_pump(C::init, C::step)
  run delayKeepsRelayOnTest = check_delay_keeps_relay_on(C::init, C::step)
  run reorderKeepsRelayOnTest = check_reorder_keeps_relay_on(C::init, C::step)
  run delayedLastCmdThenControllerDownTest = check_delayed_last_cmd_then_controller_down(C::init, C::step)
  run stackedFaultsStopPumpTest = check_stacked_faults_stop_pump(C::init, C::step)
  run reorderThenControllerDownTest = check_reorder_then_controller_down(C::init, C::step)
  run reorderTankDownControllerDownTest = check_reorder_tank_down_controller_down(C::init, C::step)
  run stuckWhileCmdAgesTest = check_stuck_while_cmd_ages(C::init, C::step)
  run stuckAfterTimeoutTest = check_stuck_after_timeout(C::init, C::step)
  run stuckReleasedStaleCmdTest = check_stuck_released_stale_cmd(C::init, C::step)
  run stuckReleasedFreshCmdTest = check_stuck_released_fresh_cmd(C::init, C::step)

  // ---------- version 2 tests ----------

  // The tank node goes down while the pump runs. The last tank reading
  // arrived at 100 ms. At 3200 ms it is older than 3 s, and the pump stops.
  run staleReadingStopsPumpTest =
    pumping_at_1s
      .then(change_fault(NodeDown(Tank), true, 1))
      .then(ticks(21))
      .expect(all { now_ms == 3100, ctrl_pump, ctrl.tank_at_ms == 100 })
      .then(tick)
      .expect(all { now_ms == 3200, not(ctrl_pump), not(relay) })
      .then(ticks(200))
      .expect(all { not(relay), plant.tank < P::TANK_MAX })

  // Worst case for the freshness rule: reorder on the controller and the tank
  // node down right after a LEVEL of 748, just under TANK_OFF. The pump runs
  // until the 13.1 s reading is older than 3 s, and the tank stays below
  // TANK_MAX.
  run worstCaseReorderNodeDownTest =
    init.then(set_plant_to(488, 1000)).then(ticks(10))
      .then(change_fault(Reorder(Controller), true, 13))
      .then(ticks(130))
      .expect(all { now_ms == 14000, ctrl.tank == 748, ctrl.tank_at_ms == 13100, ctrl_pump, relay })
      .then(change_fault(NodeDown(Tank), true, 1))
      .then(ticks(300))
      .expect(all { not(ctrl_pump), not(relay), plant.tank <= P::TANK_MAX, safe, pump_fresh })

  // The screen shows each reading as fresh or stale from the controller
  // output, so the badge is the rule that stops the pump. A reading is fresh
  // up to FRESH_MS old, and the tank and the cistern age on their own.
  pure val ctrl_both_read: C::State = { ...C::init,
    tank: 400, tank_at_ms: 0, has_tank: true,
    cistern: 600, cistern_at_ms: 1000, has_cistern: true }

  run freshnessOutputTest = init.expect(all {
    not(C::step(C::init, no_msg_input(0)).out.tank_fresh),
    not(C::step(C::init, no_msg_input(0)).out.cistern_fresh),
    val at3000 = C::step(ctrl_both_read, no_msg_input(3000)).out
    all { at3000.tank_fresh, at3000.cistern_fresh, at3000.pump },
    val at3001 = C::step(ctrl_both_read, no_msg_input(3001)).out
    all { not(at3001.tank_fresh), at3001.cistern_fresh, not(at3001.pump) },
    val at4001 = C::step(ctrl_both_read, no_msg_input(4001)).out
    all { not(at4001.tank_fresh), not(at4001.cistern_fresh), not(at4001.pump) },
  })
}
