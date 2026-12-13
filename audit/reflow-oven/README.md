# reflow-oven real-source harness

Audit evidence for [laenzlinger/reflow-oven](https://github.com/laenzlinger/reflow-oven) at
`2633e79616ae5fda778031dcb8da079e8c1754e0` (2026-05-28). Issue #113, stamp in #98.

The Quint model of fborello (#76) shows that the logic can break. This harness shows that the
**upstream source** breaks. It compiles upstream `pid.rs`, `profile.rs`, `sensor.rs` and `ssr.rs`
by `#[path]`, unmodified, and copies the body of the `loop` in `main.rs` verbatim. `gen.sh` finds
every upstream line by anchor text, so a changed upstream fails loudly instead of testing old code.

    CARGO="cargo +1.94" ./reproduce.sh      # about 100 s, exit 0 when every result is as expected

## Scenarios

| Scenario | What happens | Upstream | With `fix.diff` |
| --- | --- | --- | --- |
| `fault_pin_high` | Thermocouple fails while GPIO5 is high | GPIO5 stays high, no cutoff, plant passes 250 C | pin low at once |
| `fault_pin_low` | Same, GPIO5 low at the fault | stays low (safe) | safe |
| `stop_fault` | `/stop` during the fault | GPIO5 stays high, 0 writes after `/stop` | pin low |
| `stop_ok` | `/stop`, sensor healthy (control) | pin goes low | pin goes low |
| `sim_hot` | `/simulate` toggled with the oven at 220 C | real plant passes 250 C | pin stays low |
| `control_hot` | Same plant, no `/simulate` (control) | stays at 220 C | stays at 220 C |

## What is replaced

- `shim/`: `esp_idf_svc` items used by `ssr.rs` and `sensor.rs`. It records the GPIO5 level and
  serves the MAX31855 word. `0x00010001` is the fault word: `sensor.rs` rejects it through bit 16.
- `StatusLed`: no-op. The oven plant in `header.rs.part`: same equation as `SimulatedSensor::tick`.

No stub decides the unsafe behavior. The decision is the `continue` in the `Err` arm of `main.rs`.

## Weak points

- Only the GPIO5 level is hard evidence. The 250 C and 285 C figures come from the plant model.
- A frozen pin is unsafe only if it was high at the fault. The chance is about the duty.
- The harness starts the profile runner before the loop (`runner.start()`, 320 updates), so the
  600 s profile timeout is never exercised.
- The shim SPI never errors and does not model a reset, so a panic or reboot is not covered.
- The MAX31855 open-circuit fault bit is not checked against the datasheet here. The Adafruit
  library reads it as a fault in D0 to D2, and upstream `sensor.rs` treats bit 16 as a fault.
- `/simulate` driving the real SSR may be intentional. The upstream README does not say.
- A raw word of `0x00000000` (MISO stuck low) reads as 0.0 C and `fix.diff` does not cover it.
  Found by the refuter, not run on hardware.
- It runs on the host. Nothing here ran on an ESP32 or on a real oven.
