// ESP-NOW network and bench faults, shared by system_v1.qnt and system_v2.qnt.
//
// Every frame goes through the bench (AGENTS.md, "ESP-NOW network"), so the
// bench faults apply to every frame. This module mirrors
// firmware/bench/main/faults.h:
// - node_down: every frame from or to the node is dropped. The node still runs.
// - drop:      every matching frame is dropped.
// - delay:     every matching frame is held DELAY_MS, then sent.
// - reorder:   hold one matching frame. Send it right after the next matching
//              frame to the same destination, or after REORDER_MAX_HOLD_MS.
// - dup:       every matching frame is sent twice.
// - stuck_pump: the relay contact sticks. It keeps its state, and neither
//              PUMP_CMD nor the plant timeout moves it. Not a network fault.
// - power:     the node's 5 V feed relay is open. The node is off: it takes no
//              step and sends nothing. When power returns it boots in its
//              module's init state. Only the tank and the cistern have a feed
//              relay. Not a network fault: the system spec applies it.
// A network fault names one node and matches frames from or to that node.
// Precedence when several faults match: node_down, drop, delay, reorder, dup.
// SIM is not a frame here: it stands for the physical world, and no fault
// touches it.
module network {
  type Node = Tank | Cistern | Controller | Bench

  // LEVEL: sensor to controller. PUMP_CMD: controller to the bench relay.
  // HELLO, STATE and PUMP_STATE carry no safety data and are not modeled.
  type MsgType = Level | PumpCmd

  type Frame = { src: Node, dst: Node, typ: MsgType, value: int }

  type Fault =
    | NodeDown(Node)
    | StuckPump
    | Drop(Node)
    | Delay(Node)
    | Dup(Node)
    | Reorder(Node)
    | Power(Node)

  type Act = ActFwd | ActDrop | ActDelay | ActDup | ActReorder

  // FAULT_DELAY_MS and FAULT_REORDER_MAX_HOLD_MS in firmware/bench/main/faults.h.
  pure val DELAY_MS = 500
  pure val REORDER_MAX_HOLD_MS = 2000

  pure val NODES: Set[Node] = Set(Tank, Cistern, Controller)
  // Nodes whose 5 V feed goes through a bench relay (POWER_RELAY_* in
  // firmware/bench/main/relays.h).
  pure val POWERED_NODES: Set[Node] = Set(Tank, Cistern)

  pure val ALL_FAULTS: Set[Fault] =
    NODES.map(n => NodeDown(n))
      .union(NODES.map(n => Drop(n)))
      .union(NODES.map(n => Delay(n)))
      .union(NODES.map(n => Dup(n)))
      .union(NODES.map(n => Reorder(n)))
      .union(POWERED_NODES.map(n => Power(n)))
      .union(Set(StuckPump))

  type Delayed = { frame: Frame, due_ms: int }
  type Held = { frame: Frame, since_ms: int }
  // Frames the bench holds back.
  type Net = { delayed: List[Delayed], held: List[Held] }
  // Frames sent so far in this tick, in order, and what the bench still holds.
  type Routed = { net: Net, out: List[Frame] }

  pure val NET_EMPTY: Net = { delayed: List(), held: List() }

  pure def touches(f: Frame, n: Node): bool = f.src == n or f.dst == n

  pure def matches(faults: Set[Fault], f: Frame, kind: Node => Fault): bool =
    NODES.exists(n => touches(f, n) and faults.contains(kind(n)))

  // The bench's network action for one frame.
  pure def net_act(faults: Set[Fault], f: Frame): Act =
    if (matches(faults, f, n => NodeDown(n))) ActDrop
    else if (matches(faults, f, n => Drop(n))) ActDrop
    else if (matches(faults, f, n => Delay(n))) ActDelay
    else if (matches(faults, f, n => Reorder(n))) ActReorder
    else if (matches(faults, f, n => Dup(n))) ActDup
    else ActFwd

  // Send one new frame at time now.
  pure def send(faults: Set[Fault], now: int, acc: Routed, f: Frame): Routed =
    match net_act(faults, f) {
      | ActDrop => acc
      | ActFwd => { ...acc, out: acc.out.append(f) }
      | ActDup => { ...acc, out: acc.out.append(f).append(f) }
      | ActDelay =>
        { ...acc, net: { ...acc.net, delayed: acc.net.delayed.append({ frame: f, due_ms: now + DELAY_MS }) } }
      | ActReorder =>
        val mine = acc.net.held.select(h => h.frame.dst == f.dst)
        if (mine.length() > 0)
          {
            out: acc.out.append(f).append(mine[0].frame),
            net: { ...acc.net, held: acc.net.held.select(h => h.frame.dst != f.dst) },
          }
        else
          { ...acc, net: { ...acc.net, held: acc.net.held.append({ frame: f, since_ms: now }) } }
    }

  // Frames the bench sends at time now because their hold time is over.
  pure def release(net: Net, now: int): Routed =
    val due_delayed = net.delayed.select(d => d.due_ms <= now)
    val due_held = net.held.select(h => now - h.since_ms >= REORDER_MAX_HOLD_MS)
    {
      out: due_delayed.foldl(List(), (l, d) => l.append(d.frame))
        .concat(due_held.foldl(List(), (l, h) => l.append(h.frame))),
      net: {
        delayed: net.delayed.select(d => d.due_ms > now),
        held: net.held.select(h => now - h.since_ms < REORDER_MAX_HOLD_MS),
      },
    }

  // Faults that no controller logic can beat with the current bench: a stuck
  // relay. A controller whose PUMP_CMD stops is not exempt: the relay drops
  // out on its own (see plant::CMD_TIMEOUT_MS).
  pure def unbeatable(f: Fault): bool = f == StuckPump
}
