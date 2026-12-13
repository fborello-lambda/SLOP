// Shared tank and pump system model imported by system_v1.qnt and system_v2.qnt.
//
// Boards: tank (1) and cistern (2) sensors, controller (3), bench (4). The
// bench simulates the plant, drives the pump relay, carries every frame and
// injects the faults (network.qnt).
//
// Actions, each one a bench step that LARP can replay:
// - set_plant: the first step. Sets the true levels (`@C plant`).
// - tick:      100 ms pass (bound in system_v1/system_v2 to controller_v1/v2).
// - fault_on, fault_off: one bench fault (`@C fault`).
module system_common {
  import tank as T from "./tank"
  import cistern as K from "./cistern"
  import plant as P from "./plant"
  import network.* from "./network"

  // Structural controller contract shared by controller_v1 and controller_v2.
  type CtrlMode = Off | On

  type CtrlState = {
    mode: CtrlMode,
    tank: int,
    tank_at_ms: int,
    has_tank: bool,
    cistern: int,
    cistern_at_ms: int,
    has_cistern: bool,
  }

  type CtrlInput = {
    now_ms: int,
    tank_msg: bool,
    tank: int,
    cistern_msg: bool,
    cistern: int,
  }

  type CtrlOutput = {
    pump: bool,
    tank_fresh: bool,
    cistern_fresh: bool,
  }

  type CtrlStep = (CtrlState, CtrlInput) => { state: CtrlState, out: CtrlOutput }

  // Fixed size of one tick.
  pure val TICK_MS = 100
  // `pump_fresh` thresholds. They come from the requirement, not from the
  // controller. The controller's FRESH_MS and CISTERN_MIN must be at least as
  // strict as these. CISTERN_MIN 150 against SAFE_CISTERN_MIN 100 is the
  // intended margin.
  pure val SAFE_FRESH_MS = 3000
  pure val SAFE_CISTERN_MIN = 100
  // At most this many fault changes per run.
  pure val FAULT_BUDGET = 3
  // A fault change waits a random whole number of seconds, up to this many.
  pure val FAULT_GAP_MAX_S = 15

  // Board time, the same on every board (spec time maps 1:1 to bench time).
  var now_ms: int
  // set_plant ran.
  var started: bool
  // True levels and pump state, simulated by the bench.
  var plant: P::State
  // The pump relay, the plant output. It follows the last PUMP_CMD while that is at
  // most P::CMD_TIMEOUT_MS old, then drops out. stuck_pump holds it.
  var relay: bool
  // Value of the last PUMP_CMD that reached the bench.
  var last_cmd: bool
  var tank_node: T::State
  var cistern_node: K::State
  var ctrl: CtrlState
  // Controller output after its last step: the pump command it sends.
  var ctrl_pump: bool
  // Frames the bench holds back (delay, reorder).
  var net: Net
  var faults: Set[Fault]
  var fault_changes: int
  // Earliest time of the next fault change.
  var fault_next_ms: int
  // `safe` does not hold the controller to account now: an unbeatable fault
  // is on, or its effects are still running out (see exempt_next).
  var overflow_exempt: bool

  // ---------- one tick, as a pure function ----------

  type Tick = {
    plant: P::State,
    relay: bool,
    last_cmd: bool,
    tank_node: T::State,
    cistern_node: K::State,
    ctrl: CtrlState,
    ctrl_pump: bool,
    net: Net,
  }

  pure val NO_MSG: List[Frame] = List()

  pure def level_frames(src: Node, send_frame: bool, level: int): List[Frame] =
    if (send_frame) List({ src: src, dst: Controller, typ: Level, value: level }) else NO_MSG

  pure def ctrl_input(now: int, f: Frame): CtrlInput = {
    now_ms: now,
    tank_msg: f.src == Tank,
    tank: if (f.src == Tank) f.value else 0,
    cistern_msg: f.src == Cistern,
    cistern: if (f.src == Cistern) f.value else 0,
  }

  // Controller input for the periodic tick: no LEVEL arrived.
  pure def no_msg_input(now: int): CtrlInput =
    { now_ms: now, tank_msg: false, tank: 0, cistern_msg: false, cistern: 0 }

  def tick_step(ctrl_step: CtrlStep, s: Tick, active_faults: Set[Fault], now: int): Tick =
    // 1. Sensors read SIM, the true level, and maybe send LEVEL. A sensor
    // without power takes no step and sends nothing. A frame it sent before
    // the cut and that still sits in `net` (held by delay or reorder) is
    // still delivered: the cut stops the board, not the bench.
    val tank_powered = not(active_faults.contains(Power(Tank)))
    val cistern_powered = not(active_faults.contains(Power(Cistern)))
    val tr = T::step(s.tank_node, { now_ms: now, sim: s.plant.tank })
    val kr = K::step(s.cistern_node, { now_ms: now, sim: s.plant.cistern })
    val fresh_frames =
      level_frames(Tank, tank_powered and tr.out.send, tr.out.level)
        .concat(level_frames(Cistern, cistern_powered and kr.out.send, kr.out.level))
    // 2. The bench sends held frames that are due, then routes the new ones.
    val routed = fresh_frames.foldl(release(s.net, now), (acc, f) => send(active_faults, now, acc, f))
    // 3. The controller steps once per LEVEL that arrived, then once for the tick.
    val ctrl_inputs = routed.out
      .select(f => f.dst == Controller)
      .foldl(List(), (l, f) => l.append(ctrl_input(now, f)))
      .append(no_msg_input(now))
    val cr = ctrl_inputs.foldl(
      { st: s.ctrl, pump: s.ctrl_pump },
      (acc, inp) => {
        val r = ctrl_step(acc.st, inp)
        { st: r.state, pump: r.out.pump }
      }
    )
    // 4. Glue sends the pump command as PUMP_CMD after every tick.
    val cmd = { src: Controller, dst: Bench, typ: PumpCmd, value: if (cr.pump) 1 else 0 }
    val to_bench = send(active_faults, now, { net: routed.net, out: routed.out.select(f => f.dst == Bench) }, cmd)
    // 5. The plant sets the relay and moves water for 100 ms. The relay
    // follows the last PUMP_CMD while it is fresh (see P::CMD_TIMEOUT_MS),
    // unless stuck_pump holds it.
    val last = to_bench.out.foldl(s.last_cmd, (_b, f) => f.value == 1)
    val pr = P::step(s.plant, {
      now_ms: now,
      cmd_msg: to_bench.out.length() > 0,
      cmd: last,
      relay: s.relay,
      stuck: active_faults.contains(StuckPump),
    })
    {
      plant: pr.state,
      relay: pr.out.pump,
      last_cmd: last,
      tank_node: if (tank_powered) tr.state else s.tank_node,
      cistern_node: if (cistern_powered) kr.state else s.cistern_node,
      ctrl: cr.st,
      ctrl_pump: cr.pump,
      net: to_bench.net,
    }

  // ---------- shared actions ----------

  action init_with(ctrl_init: CtrlState): bool = all {
    now_ms' = 0,
    started' = false,
    plant' = P::init,
    relay' = false,
    last_cmd' = false,
    tank_node' = T::init,
    cistern_node' = K::init,
    ctrl' = ctrl_init,
    ctrl_pump' = false,
    net' = NET_EMPTY,
    faults' = Set(),
    fault_changes' = 0,
    fault_next_ms' = 0,
    overflow_exempt' = false,
  }

  action set_plant_to(tank: int, cistern: int): bool = all {
    not(started),
    started' = true,
    plant' = { ...plant, tank: tank, cistern: cistern },
    now_ms' = now_ms,
    relay' = relay,
    last_cmd' = last_cmd,
    tank_node' = tank_node,
    cistern_node' = cistern_node,
    ctrl' = ctrl,
    ctrl_pump' = ctrl_pump,
    net' = net,
    faults' = faults,
    fault_changes' = fault_changes,
    fault_next_ms' = fault_next_ms,
    overflow_exempt' = overflow_exempt,
  }

  action set_plant = {
    nondet tank = 0.to(8).map(x => x * 100).oneOf()
    nondet cistern = 0.to(10).map(x => x * 100).oneOf()
    set_plant_to(tank, cistern)
  }

  action tick_with(ctrl_step: CtrlStep): bool = {
    val now = now_ms + TICK_MS
    val r = tick_step(
      ctrl_step,
      { plant: plant, relay: relay, last_cmd: last_cmd, tank_node: tank_node,
        cistern_node: cistern_node, ctrl: ctrl, ctrl_pump: ctrl_pump, net: net },
      faults,
      now
    )
    all {
      started,
      now_ms' = now,
      plant' = r.plant,
      relay' = r.relay,
      last_cmd' = r.last_cmd,
      tank_node' = r.tank_node,
      cistern_node' = r.cistern_node,
      ctrl' = r.ctrl,
      ctrl_pump' = r.ctrl_pump,
      net' = r.net,
      started' = started,
      faults' = faults,
      fault_changes' = fault_changes,
      fault_next_ms' = fault_next_ms,
      overflow_exempt' = exempt_next(
        overflow_exempt, unbeatable_on(faults), r.plant.tank, r.relay, r.ctrl_pump
      ),
    }
  }

  // Change one fault. `gap_s` picks the earliest time of the next change.
  // When a power fault ends, the node boots again in its init state.
  action change_fault(f: Fault, turn_on: bool, gap_s: int): bool = all {
    started,
    fault_changes < FAULT_BUDGET,
    now_ms >= fault_next_ms,
    now_ms % 1000 == 0,
    faults.contains(f) != turn_on,
    faults' = if (turn_on) faults.union(Set(f)) else faults.exclude(Set(f)),
    fault_changes' = fault_changes + 1,
    fault_next_ms' = now_ms + 1000 * gap_s,
    // Turning a fault off ends nothing here: the next tick decides.
    overflow_exempt' = (overflow_exempt or (turn_on and unbeatable(f))),
    now_ms' = now_ms,
    started' = started,
    plant' = plant,
    relay' = relay,
    last_cmd' = last_cmd,
    tank_node' = if (f == Power(Tank) and not(turn_on)) T::init else tank_node,
    cistern_node' = if (f == Power(Cistern) and not(turn_on)) K::init else cistern_node,
    ctrl' = ctrl,
    ctrl_pump' = ctrl_pump,
    net' = net,
  }

  action fault_on = {
    nondet fault = ALL_FAULTS.oneOf()
    nondet gap_s = 1.to(FAULT_GAP_MAX_S).oneOf()
    change_fault(fault, true, gap_s)
  }

  action fault_off = {
    nondet fault = ALL_FAULTS.oneOf()
    nondet gap_s = 1.to(FAULT_GAP_MAX_S).oneOf()
    change_fault(fault, false, gap_s)
  }

  // ---------- overflow exemption ----------

  // An unbeatable fault (see network::unbeatable) is on.
  pure def unbeatable_on(active_faults: Set[Fault]): bool =
    active_faults.exists(f => unbeatable(f))

  // The exemption after a tick. It is on while an unbeatable fault is on.
  // After the fault clears it stays on only while the fault's effects run
  // out: the tank is still above TANK_MAX, or the relay does not yet follow
  // the controller (a stale PUMP_CMD is still on its way, for example under
  // delay). The first tick with neither ends it, and a later overflow breaks
  // `safe`. The plant has no drain, so an overflow that started under the
  // fault stays exempt for the rest of the run.
  pure def exempt_next(exempt: bool, active: bool, tank: int, relay_on: bool, cmd: bool): bool =
    active or (exempt and (tank > P::TANK_MAX or relay_on != cmd))

  // ---------- invariants ----------

  // The true tank level never passes the maximum, unless the overflow is
  // exempt (see exempt_next). This is the invariant checked everywhere.
  val safe = overflow_exempt or plant.tank <= P::TANK_MAX

  // The pump is on only if the tank reading is fresh and below the maximum,
  // and the cistern reading is above the minimum. "Fresh" is the age since
  // the reading arrived, the only age the controller can measure.
  val pump_fresh =
    ctrl_pump implies all {
      ctrl.has_tank,
      now_ms - ctrl.tank_at_ms <= SAFE_FRESH_MS,
      ctrl.tank < P::TANK_MAX,
      ctrl.has_cistern,
      ctrl.cistern > SAFE_CISTERN_MIN,
    }

  // ---------- pure unit tests (run automatically in every importing system) ----------

  pure val CTRL_ZERO: CtrlState = {
    mode: Off,
    tank: 0, tank_at_ms: 0, has_tank: false,
    cistern: 0, cistern_at_ms: 0, has_cistern: false,
  }
  pure val TANK_LEVEL: Frame = { src: Tank, dst: Controller, typ: Level, value: 400 }
  pure val CISTERN_LEVEL: Frame = { src: Cistern, dst: Controller, typ: Level, value: 600 }
  pure val NOTHING_SENT: Routed = { net: NET_EMPTY, out: List() }

  // A plant state whose last PUMP_CMD was ON at 0 ms.
  pure val cmd_on_at_0: P::State = { ...P::init, cmd_on: true, cmd_at_ms: 0 }
  pure def quiet(now: int): P::Input =
    { now_ms: now, cmd_msg: false, cmd: false, relay: true, stuck: false }

  run dropTest = init_with(CTRL_ZERO).expect(all {
    send(Set(Drop(Tank)), 0, NOTHING_SENT, TANK_LEVEL) == NOTHING_SENT,
    send(Set(Drop(Controller)), 0, NOTHING_SENT, TANK_LEVEL) == NOTHING_SENT,
    send(Set(Drop(Cistern)), 0, NOTHING_SENT, TANK_LEVEL).out == List(TANK_LEVEL),
  })

  run nodeDownTest = init_with(CTRL_ZERO).expect(all {
    send(Set(NodeDown(Tank)), 0, NOTHING_SENT, TANK_LEVEL) == NOTHING_SENT,
    // node_down wins over dup.
    send(Set(NodeDown(Tank), Dup(Tank)), 0, NOTHING_SENT, TANK_LEVEL) == NOTHING_SENT,
  })

  run delayTest = init_with(CTRL_ZERO).expect(
    val held = send(Set(Delay(Tank)), 0, NOTHING_SENT, TANK_LEVEL)
    all {
      held.out == List(),
      release(held.net, 400).out == List(),
      release(held.net, 500).out == List(TANK_LEVEL),
      release(held.net, 500).net == NET_EMPTY,
    }
  )

  run dupTest = init_with(CTRL_ZERO).expect(
    send(Set(Dup(Tank)), 0, NOTHING_SENT, TANK_LEVEL).out == List(TANK_LEVEL, TANK_LEVEL)
  )

  run reorderTest = init_with(CTRL_ZERO).expect(
    val fs = Set(Reorder(Controller))
    val first = send(fs, 0, NOTHING_SENT, TANK_LEVEL)
    val second = send(fs, 100, first, CISTERN_LEVEL)
    all {
      first.out == List(),
      second.out == List(CISTERN_LEVEL, TANK_LEVEL),
      second.net == NET_EMPTY,
      release(first.net, 1900).out == List(),
      release(first.net, 2000).out == List(TANK_LEVEL),
    }
  )

  run exemptNextTest = init_with(CTRL_ZERO).expect(all {
    // An unbeatable fault is on.
    exempt_next(false, true, 500, false, false),
    // No exemption without a fault.
    not(exempt_next(false, false, 950, true, false)),
    // Fault cleared, tank at or below TANK_MAX, relay follows: it ends.
    not(exempt_next(true, false, 500, false, false)),
    not(exempt_next(true, false, P::TANK_MAX, true, true)),
    // Fault cleared, overflow still in progress: it stays.
    exempt_next(true, false, P::TANK_MAX + 1, false, false),
    // Fault cleared, a stale PUMP_CMD still runs the pump: it stays.
    exempt_next(true, false, 850, true, false),
  })

  // At 1000 ms the command is fresh; at 1100 ms it is stale and forgotten.
  // A forgotten command never turns the pump on again, even when a wrapped
  // 32-bit clock makes its age look small or negative.
  run staleCmdStaysForgottenTest = init_with(CTRL_ZERO).expect(all {
    P::step(cmd_on_at_0, quiet(1000)).out.pump,
    val stale = P::step(cmd_on_at_0, quiet(1100))
    all {
      not(stale.out.pump),
      not(stale.state.cmd_on),
      not(P::step(stale.state, quiet(500)).out.pump),
      not(P::step(stale.state, quiet(-5)).out.pump),
      not(P::step(stale.state, quiet(1100 + 2147483648)).out.pump),
    },
  })

  // A PUMP_CMD in the same step the timeout would fire keeps the relay on.
  run cmdOnTimeoutStepTest = init_with(CTRL_ZERO).expect(all {
    not(P::step(cmd_on_at_0, quiet(1100)).out.pump),
    P::step(cmd_on_at_0, { ...quiet(1100), cmd_msg: true, cmd: true }).out.pump,
    not(P::step(cmd_on_at_0, { ...quiet(1100), cmd_msg: true, cmd: false }).out.pump),
  })

  // ---------- shared behavioral test helpers ----------

  action ticks_with(ctrl_step: CtrlStep, n: int): bool = n.reps(_ => tick_with(ctrl_step))

  action pumping_at_1s_with(ctrl_init: CtrlState, ctrl_step: CtrlStep): bool =
    init_with(ctrl_init).then(set_plant_to(300, 1000)).then(ticks_with(ctrl_step, 10))

  action tick_relay_on_with(ctrl_step: CtrlStep): bool = all { relay, tick_with(ctrl_step) }

  action check_set_plant(ci: CtrlState): bool =
    init_with(ci).then(set_plant_to(300, 800))
      .expect(all { started, now_ms == 0, plant.tank == 300, plant.cistern == 800, not(relay) })

  action check_tick_starts_pump(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(300, 800)).then(tick_with(cs))
      .expect(all {
        now_ms == 100, ctrl.tank == 300, ctrl.cistern == 800,
        ctrl_pump, relay, plant.tank == 302, plant.cistern == 798,
      })

  action check_tick_needs_set_plant(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(tick_with(cs).fail())

  action check_full_tank_stays_off(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(600, 800)).then(ticks_with(cs, 20))
      .expect(all { not(ctrl_pump), not(relay), plant.tank == 600 })

  action check_low_cistern_stays_off(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(300, 150)).then(ticks_with(cs, 20))
      .expect(all { not(ctrl_pump), not(relay), plant.cistern == 150 })

  action check_fill_stops_at_threshold(ci: CtrlState, cs: CtrlStep, tank_off: int): bool =
    init_with(ci).then(set_plant_to(700, 800)).then(ticks_with(cs, 1))
      .expect(not(ctrl_pump))
      .then(init_with(ci)).then(set_plant_to(490, 800)).then(ticks_with(cs, 150))
      .expect(all { not(ctrl_pump), not(relay), plant.tank >= tank_off, plant.tank < P::TANK_MAX })

  action check_fault_on_off(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Drop(Tank), true, 1))
      .expect(all { faults == Set(Drop(Tank)), fault_changes == 1, fault_next_ms == 2000 })
      .then(ticks_with(cs, 10))
      .then(change_fault(Drop(Tank), false, 1))
      .expect(faults == Set())

  action check_fault_needs_whole_second(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(300, 800)).then(tick_with(cs))
      .then(change_fault(Drop(Tank), true, 1).fail())

  action check_fault_budget(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Dup(Tank), true, 1)).then(ticks_with(cs, 10))
      .then(change_fault(Dup(Cistern), true, 1)).then(ticks_with(cs, 10))
      .then(change_fault(Dup(Controller), true, 1)).then(ticks_with(cs, 10))
      .then(change_fault(Delay(Tank), true, 1).fail())

  action check_delayed_level(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(300, 800))
      .then(change_fault(Delay(Tank), true, 1))
      .then(tick_with(cs))
      .expect(not(ctrl.has_tank))
      .then(ticks_with(cs, 5))
      .expect(all { ctrl.has_tank, ctrl.tank_at_ms == 600, ctrl.tank == 300 })

  action check_power_cut_restarts_tank(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Power(Tank), true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { ctrl.tank_at_ms == 100, tank_node == { mode: T::Run, last_ms: 100 } })
      .then(change_fault(Power(Tank), false, 1))
      .expect(all { faults == Set(), tank_node.mode == T::Boot, tank_node == T::init })
      .then(tick_with(cs))
      .expect(all { ctrl.tank_at_ms == 2100, tank_node == { mode: T::Run, last_ms: 2100 } })

  action check_power_cut_restarts_cistern(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Power(Cistern), true, 1))
      .then(ticks_with(cs, 10))
      .expect(all {
        ctrl.cistern_at_ms == 100,
        ctrl.tank_at_ms == 1100,
        cistern_node == { mode: K::Run, last_ms: 100 },
      })
      .then(change_fault(Power(Cistern), false, 1))
      .expect(all { faults == Set(), cistern_node.mode == K::Boot, cistern_node == K::init })
      .then(tick_with(cs))
      .expect(all { ctrl.cistern_at_ms == 2100, cistern_node == { mode: K::Run, last_ms: 2100 } })

  action check_stuck_pump(ci: CtrlState, cs: CtrlStep, tank_off: int): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(StuckPump, true, 1))
      .expect(overflow_exempt)
      .then(ticks_with(cs, 250))
      .expect(all { now_ms == 26000, not(ctrl_pump), not(last_cmd), relay, plant.tank > tank_off })
      .then(change_fault(StuckPump, false, 1))
      .then(tick_with(cs))
      .expect(not(relay))

  action check_nondet_wrappers(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant)
      .expect(all {
        started, plant.tank % 100 == 0, plant.tank <= 800,
        plant.cistern % 100 == 0, plant.cistern <= 1000,
      })
      .then(fault_on)
      .expect(all {
        faults.size() == 1, fault_changes == 1,
        fault_next_ms >= 1000, fault_next_ms <= 1000 * FAULT_GAP_MAX_S,
        overflow_exempt == unbeatable_on(faults),
      })
      .then(ticks_with(cs, 10))
      .expect(overflow_exempt == unbeatable_on(faults))

  action check_nondet_fault_off_needs_fault(ci: CtrlState): bool =
    init_with(ci).then(set_plant).then(fault_off.fail())

  action check_fault_cleared_ends_exemption(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 10))
      .expect(overflow_exempt)
      .then(change_fault(StuckPump, false, 1))
      .then(tick_with(cs))
      .expect(all { not(overflow_exempt), relay, plant.tank < P::TANK_MAX, safe })

  action check_overflow_in_progress_stays_exempt(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 300))
      .expect(all { now_ms == 31000, relay, plant.tank > P::TANK_MAX, overflow_exempt, safe })
      .then(change_fault(StuckPump, false, 1))
      .then(ticks_with(cs, 10))
      .expect(all { not(relay), plant.tank > P::TANK_MAX, overflow_exempt, safe })

  action check_controller_down_stops_pump(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(NodeDown(Controller), true, 1))
      .expect(all { relay, not(overflow_exempt) })
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 2000, relay })
      .then(tick_with(cs))
      .expect(all { now_ms == 2100, not(relay), plant.tank == 340 })
      .then(ticks_with(cs, 200))
      .expect(all { not(relay), plant.tank == 340, not(overflow_exempt), safe })

  action check_controller_drop_stops_pump(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Drop(Controller), true, 1))
      .then(ticks_with(cs, 11))
      .expect(all { not(relay), plant.tank == 340, not(overflow_exempt), safe })

  action check_delay_keeps_relay_on(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Delay(Controller), true, 1))
      .then(30.reps(_ => tick_relay_on_with(cs)))
      .then(change_fault(Delay(Controller), false, 1))
      .then(30.reps(_ => tick_relay_on_with(cs)))
      .expect(relay)

  action check_reorder_keeps_relay_on(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(Reorder(Controller), true, 1))
      .then(30.reps(_ => tick_relay_on_with(cs)))
      .expect(relay)

  action check_delayed_last_cmd_then_controller_down(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(488, 1000)).then(ticks_with(cs, 10))
      .then(change_fault(Delay(Controller), true, 1))
      .then(ticks_with(cs, 130))
      .expect(all { now_ms == 14000, relay, ctrl_pump, ctrl.tank == 748, plant.tank == 768 })
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 15))
      .expect(all { now_ms == 15500, relay })
      .then(tick_with(cs))
      .expect(all { now_ms == 15600, not(relay), plant.tank == 798 })
      .then(ticks_with(cs, 300))
      .expect(all { not(relay), plant.tank == 798, safe, not(overflow_exempt) })

  // Worst case of relay_sweep.mjs (`pnpm run sweep:relay`): tank 839.
  action check_stacked_faults_stop_pump(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(489, 1000)).then(ticks_with(cs, 10))
      .then(change_fault(Delay(Controller), true, 1))
      .then(ticks_with(cs, 130))
      .expect(all { now_ms == 14000, relay, ctrl.tank == 749, plant.tank == 769 })
      .then(change_fault(NodeDown(Tank), true, 1))
      .then(ticks_with(cs, 20))
      .expect(all { now_ms == 16000, relay, ctrl_pump, plant.tank == 809 })
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 15))
      .expect(all { now_ms == 17500, relay, plant.tank == 839 })
      .then(tick_with(cs))
      .expect(all { now_ms == 17600, not(relay) })
      .then(ticks_with(cs, 300))
      .expect(all { not(relay), plant.tank == 839, safe, not(overflow_exempt) })

  action check_reorder_then_controller_down(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(488, 1000)).then(ticks_with(cs, 10))
      .then(change_fault(Reorder(Controller), true, 1))
      .then(ticks_with(cs, 130))
      .expect(all { now_ms == 14000, relay, plant.tank == 768 })
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 15000, relay })
      .then(tick_with(cs))
      .expect(all { now_ms == 15100, not(relay), plant.tank == 788 })
      .then(ticks_with(cs, 300))
      .expect(all { not(relay), plant.tank == 788, safe, not(overflow_exempt) })

  action check_reorder_tank_down_controller_down(ci: CtrlState, cs: CtrlStep): bool =
    init_with(ci).then(set_plant_to(488, 1000)).then(ticks_with(cs, 10))
      .then(change_fault(Reorder(Controller), true, 1))
      .then(ticks_with(cs, 130))
      .then(change_fault(NodeDown(Tank), true, 1))
      .then(ticks_with(cs, 20))
      .expect(all { now_ms == 16000, relay, ctrl_pump, plant.tank == 808 })
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 17000, relay })
      .then(tick_with(cs))
      .expect(all { now_ms == 17100, not(relay), plant.tank == 828 })
      .then(ticks_with(cs, 300))
      .expect(all { not(relay), plant.tank == 828, safe, not(overflow_exempt) })

  action check_stuck_while_cmd_ages(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 2000, relay })
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 30))
      .expect(all { now_ms == 5000, relay, plant.tank == 400 })

  action check_stuck_after_timeout(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 20))
      .expect(all { now_ms == 3000, not(relay) })
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 10))
      .then(change_fault(NodeDown(Controller), false, 1))
      .then(ticks_with(cs, 30))
      .expect(all { now_ms == 7000, ctrl_pump, last_cmd, not(relay) })

  action check_stuck_released_stale_cmd(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(NodeDown(Controller), true, 1))
      .then(ticks_with(cs, 10))
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 3000, relay })
      .then(change_fault(StuckPump, false, 1))
      .then(tick_with(cs))
      .expect(all { now_ms == 3100, not(relay) })

  action check_stuck_released_fresh_cmd(ci: CtrlState, cs: CtrlStep): bool =
    pumping_at_1s_with(ci, cs)
      .then(change_fault(StuckPump, true, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 2000, relay })
      .then(change_fault(StuckPump, false, 1))
      .then(ticks_with(cs, 10))
      .expect(all { now_ms == 3000, relay, ctrl_pump })
}
