# SLOP

**S**pec, **L**ogic, **O**bserve, **P**rove.

SLOP turns a safety spec into firmware logic.
It then tests that firmware on real boards, with injected faults.
Every board gets a signed test report.

SLOP tests the whole system, not one board alone.
Sensors, network, controller and actuators run together, and the test checks how they interact.

SLOP is a generic pipeline.
The tank and pump system in `quint/tank_pump/` is only the [demo](#demo-tank-and-pump).
Any system works: one Quint module per node, a system spec and a `slop.toml`.

You can start before a spec exists.
In the chat, an AI agent helps you design the system: the boards, the sensors, the actuators, the nodes and the firmware split.
If the system needs its own boards, the agent designs them first: schematic and PCB in KiCad, and a case if you ask for one.
Then the agent writes the Quint spec and the `slop.toml`.
Then the pipeline runs: check and prove, generate logic, build, flash, LARP, report.
The agent never writes the safety logic.
A deterministic generator writes the logic from the spec, for each board, in C or Rust.

In the app you can go back to any stage.
A change in one stage marks every later stage as stale, and the agent runs them again.

## Pipeline

```mermaid
flowchart TD
  A["1 Idea<br/>what the system does, where it lives,<br/>safety questions"]
  Q{"New boards<br/>needed?"}
  subgraph HW["HARDWARE, optional"]
    H1["2 Schematic and PCB<br/>KiCad, rule checks, pin map"]
    H2["3 Case, if asked<br/>material from the environment"]
  end
  subgraph S["SPEC"]
    B["4 Spec<br/>Quint model and invariants"]
    C["5 Check and prove<br/>find a breaking trace,<br/>Lean proof (beta)"]
  end
  subgraph L["LOGIC"]
    D["6 Generate<br/>logic per board, C or Rust,<br/>state diagrams"]
    E["7 Compile<br/>ESP-IDF, boot test in the emulator"]
    F["8 Flash<br/>esptool-js from Chrome"]
  end
  subgraph O["OBSERVE"]
    G["9 LARP replay<br/>whole system on real boards,<br/>trace and faults"]
  end
  subgraph P["PROVE"]
    R["10 Signed report<br/>spec, hardware, firmware, chip, verdict"]
  end
  A --> Q
  Q -- yes --> H1 --> H2 --> B
  Q -- no --> B
  B --> C --> D --> E --> F --> G --> R
  G -. "board differs from trace: fix the spec" .-> B

  classDef agent fill:#fde68a,stroke:#b45309,color:#000
  classDef tool fill:#dbeafe,stroke:#1d4ed8,color:#000
  classDef board fill:#bbf7d0,stroke:#15803d,color:#000
  class A,Q,H1,H2,B agent
  class C,D,E,R tool
  class F,G board
```

- Amber: an AI agent works here. It never writes safety logic.
- Blue: a deterministic tool works here.
- Green: a real board takes part.

| Phase | What happens |
| --- | --- |
| Hardware | Only when the system needs its own boards. The agent writes the schematic and the PCB in [KiCad](https://www.kicad.org). KiCad checks the electrical and layout rules. The pin map for the firmware comes from the netlist, so no agent types a pin number. The agent asks if a case is needed. The case material follows the environment: for example, a PLA case in the sun on a farm can soften. |
| Spec | You design the system in chat with the agent: boards, sensors, actuators, nodes and the firmware split. The agent asks safety questions. It writes a [Quint](https://quint.sh) spec and the `slop.toml`. Quint searches for a trace that breaks an invariant. A Lean proof through Quint's Veil backend (beta) shows that the invariant holds in every reachable state. |
| Logic | Each board has its own part of the spec. A generator turns each part into C or Rust logic and a state diagram. The server compiles the firmware and boots each image in Espressif's emulator. The browser flashes it. |
| Observe | **LARP** (Live-Action Replay of Proof traces) replays the trace on the real boards, as one system. It injects faults. The web app shows board and trace side by side. |
| Prove | The server signs a report: spec hash, hardware hash, firmware hash, chip ID, tool versions, proof, invariants and trace results. The web app checks the report against the board. |

## Bench

The bench below runs the demo.
Another system has other nodes and another plant model.

```mermaid
flowchart LR
  Browser["Browser<br/>chat, diagram, live log"]
  Server["Server<br/>agent, Quint, build, signing"]
  Browser <-->|WebSocket| Server

  subgraph Rig["Bench rig: ESP-NOW radio, one shared 5 V bus"]
    Tank["Tank node<br/>ESP32-C3<br/>runs its logic"]
    Cistern["Cistern node<br/>ESP32-C3<br/>runs its logic"]
    Bench["Bench board<br/>ESP32-S3-ETH-8DI-8RO<br/>hub, log, plant model, faults,<br/>pump relay, power relays"]
    Ctrl["Controller<br/>ESP32-S3 with 7 inch screen<br/>runs its logic"]
    Tank <--> Bench
    Cistern <--> Bench
    Bench <--> Ctrl
  end

  Server <-->|"USB serial<br/>log and commands"| Bench
  Browser -->|"USB flash<br/>Web Serial"| Ctrl
```

The bench board is test equipment, not part of the product.
It does three things:

- It collects all information in one place. All ESP-NOW traffic goes through it. It logs every message to the server.
- It injects faults. It can drop, delay, duplicate or reorder a message, or silence a node.
- It can switch boards off. Its relays can cut a board's 5 V feed, to test a real power loss.

The test is about how the sensors, the network and the controller interact:

- The bench simulates the tank and the cistern. It sends each sensor node its simulated level.
- The bench relay is the pump. It clicks when the controller asks for the pump.
- Each board runs logic generated from its own part of the spec, in C or Rust.
- The two C3 nodes and the controller share one 5 V bus.
- Faults live in the bench firmware. They never live in node logic.

## Demo: tank and pump

- **Invariant:** the pump runs only if the tank reading is fresh and below the maximum, and the cistern is above the minimum.
- **v1:** LARP silences the tank node while the pump runs. The controller keeps the last low reading. The web app shows the true tank level from the bench, and the tank overflows there.
- **v2:** the spec adds a rule. With no fresh tank data for 3 s, the pump stops. The same trace now passes.
- **OTA check:** an untested firmware update changes the firmware hash. The report no longer matches the board and turns red.

## Repo layout

| Folder | Content |
| --- | --- |
| `slop.toml` | Manifest: the system spec and each board with its language. |
| `landing-page/` | Static landing page. One big SLOP button opens the app. |
| `app/` | Web app: chat, diagram, code view, live log, devices. |
| `quint/` | Quint specs, one folder per system, and trace fixtures. |
| `cli/` | Rust `slop` CLI and MCP server. It runs every pipeline step. |
| `app-skills/` | Skills and data for the agents that run the pipeline inside the app. |
| `firmware/` | ESP-IDF projects, one per board. The demo has controller, tank, cistern and bench. |
| `hardware/` | KiCad projects, one per custom board, with the scripts that generate them. |
| `mechanical/` | Cases, one per custom board. Planned. |
| `.agents/skills/` | Skills for agents that work on this repo. |

## Limits

- The check and the Lean proof are about the model. They do not prove the firmware.
- The Lean proof uses Quint's Veil backend, which is new. We mark every proof result as beta.
- Replay covers only the traces we choose.
- The C and Rust generators are not verified.
- Spec integers are unbounded. Generated code uses 32-bit integers.
- The plant is a simulation. Analog behavior and fine timing are out of scope.
- The emulator boots each image, but it does not model the radio between boards. Only the real bench tests the network.
- KiCad rule checks find rule errors. They do not find a wrong circuit idea.
- A signed report is evidence. It is not a certification.

## Claude Code plugin and MCP

Use SLOP from Claude Code or any MCP-compatible agent in another repository
without running the web app. See
[docs/claude-code-plugin.md](docs/claude-code-plugin.md) for install and
quickstart instructions (`claude plugin marketplace add fborello-lambda/SLOP`).

## Contributing

Tasks live in GitHub issues, in four slices that agents build in parallel.
[AGENTS.md](AGENTS.md) has the repo layout, toolchain, commands, interfaces and rules.
It also shows how to add a new system.
