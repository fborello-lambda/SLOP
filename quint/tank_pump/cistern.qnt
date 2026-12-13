// Cistern sensor node (ESP32-C3, node id 2).
//
// The bench sends the node its true cistern level as SIM. The node passes the
// latest SIM value to the controller as LEVEL, once per PERIOD_MS.
// The node makes no safety decision. It only reports.
// tank.qnt mirrors this module. Make every change in both.
module cistern {
  type Mode = Boot | Run

  type State = {
    mode: Mode,
    // Board time of the last LEVEL this node sent.
    last_ms: int,
  }

  type Input = {
    now_ms: int,
    // Latest SIM value from the bench, permille 0..1000.
    sim: int,
  }

  type Output = {
    // Send one LEVEL message with `level` in this step.
    send: bool,
    level: int,
  }

  // LEVEL period. Matches LEVEL_PERIOD_US in
  // firmware/common/slop_sensor/slop_sensor.c.
  pure val PERIOD_MS = 1000

  pure val init: State = { mode: Boot, last_ms: 0 }

  pure def step(s: State, i: Input): { state: State, out: Output } =
    match s.mode {
      | Boot =>
        { state: { mode: Run, last_ms: i.now_ms }, out: { send: true, level: i.sim } }
      | Run =>
        if (i.now_ms - s.last_ms >= PERIOD_MS)
          { state: { mode: Run, last_ms: i.now_ms }, out: { send: true, level: i.sim } }
        else
          { state: s, out: { send: false, level: i.sim } }
    }
}
