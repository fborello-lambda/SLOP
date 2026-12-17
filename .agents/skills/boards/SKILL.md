---
name: boards
description: Build, flash and read the SLOP boards from an agent session. Covers the bench (Waveshare ESP32-S3-ETH-8DI-8RO), the 7 inch controller (Waveshare ESP32-S3-Touch-LCD-7, 800x480) and the ESP32-C3 nodes. Use for firmware bring-up, flashing, serial logs and ESP-NOW tests on real hardware.
---

# Boards

Read `AGENTS.md` first. Its hard rules apply to every step here.

The boards are not always connected. Run `slop devices` first. If a board you need is missing, stop and ask a person to connect it. Do not skip the step or report it as passed.

## The boards

| Role | Board | Chip | Flash and PSRAM | USB |
| --- | --- | --- | --- | --- |
| bench | Waveshare ESP32-S3-ETH-8DI-8RO | ESP32-S3 (WROOM-1U-N16R8) | 16 MB, 8 MB | USB-C, native USB Serial/JTAG |
| controller | Waveshare ESP32-S3-Touch-LCD-7 (800x480) | ESP32-S3 (N16R8) | 16 MB, 8 MB | USB-C to a CH343 UART bridge (confirmed). Console on UART0, 115200 |
| tank, cistern | ESP32-C3 mini boards | ESP32-C3 | 4 MB embedded (XMC) (confirmed) | USB-C, native USB Serial/JTAG (confirmed) |

The pin facts below come from community configs.
Confirm each fact with the Waveshare wiki or demo code before you depend on it.
Then mark it as confirmed in this file, in the same pull request.

### Bench

- Relays 1 to 8: a TCA9554 I/O expander at I2C address `0x20` (confirmed). Relay n is expander pin P(n-1), high means on (confirmed, demo `Set_EXIO` and `Relay_CHx_On`).
- I2C SDA is GPIO42, SCL is GPIO41 (confirmed). The PCF85063 RTC shares the bus, RTC INT on GPIO40.
- Use the `espressif/esp_io_expander_tca9554` component for the relays (pinned 2.0.3 in `firmware/bench/main/idf_component.yml`).
- Trap: the component resets the chip to all inputs with the output register at `0xff`, and `esp_io_expander_set_level` refuses an input pin. Set every pin to output first and the relays all switch ON for a moment. Write the output register to `0` through `write_output_reg`, then set the direction (see `firmware/bench/main/relays.c`).
- The TCA9554 keeps its registers across an ESP32 reset, so a relay stays on until the firmware starts again and writes `0`.
- `esp_io_expander_get_level` reads the input register, the real level of P0 to P7. In the relay bring-up it read back `0xff` with all relays on and `0x00` with all off. That proves the expander pin state, not the relay contact.
- Digital inputs 1 to 8: GPIO4 to GPIO11 (confirmed, demo `WS_DIN.h`). They are optocoupler inputs. The demo uses an internal pull-up and inverts the reading. Neither the wiki nor the demo gives the input voltage threshold, and Waveshare publishes no schematic for this board. The wiki only says "no extra power supply required for the isolated terminal". Treat them as 5 V or more, never a 3.3 V GPIO, until someone measures it.
- Buzzer: GPIO46. RGB LED (WS2812): GPIO38 (confirmed, demo `WS_GPIO.h`).
- W5500 Ethernet on SPI: MOSI 13, MISO 14, SCLK 15, CS 16, INT 12.
- Power: 5 V on USB-C, or 7 to 36 V on the terminal. In the relay bring-up, on USB power alone, the bench drove all 8 relay outputs high for 30 s with no brownout reset (brownout detector on, level 7). That proves the expander pins, not that the coils pulled in. Nobody listened for the click yet.
- The WROOM-1U module has no PCB antenna, only an antenna connector. In the ESP-NOW bring-up the bench heard the boards weakly (RSSI -72 to -95 dBm at desk range). Check that an antenna is fitted.
- Wiki: <https://www.waveshare.com/wiki/ESP32-S3-ETH-8DI-8RO>. Demo code: the zip linked from the wiki (`ESP32-S3-POE-ETH-8DI-8RO-Demo.zip`). There is no Waveshare GitHub repo for this board.

### Controller

The controller is the ESP32-S3-Touch-LCD-7 (800x480), not the ESP32-S3-Touch-LCD-7B (1024x600).
Until 2026-12-12 this file and the firmware said 7B. Two facts gave the board away: the screen showed only the top-left 800x480 of a 1024x600 UI, and the board answers as a CH422G expander, which only the LCD-7 has.

Sources:
the wiki <https://www.waveshare.com/wiki/ESP32-S3-Touch-LCD-7>,
the demo <https://github.com/waveshareteam/ESP32-S3-Touch-LCD-7> (`examples/ESP-IDF/08_lvgl_v8_demo/components/waveshare_rgb_lcd_port.h` and `.c`),
and the board file of ESP32_Display_Panel, <https://github.com/esp-arduino-libs/ESP32_Display_Panel/blob/master/src/board/supported/waveshare/BOARD_WAVESHARE_ESP32_S3_TOUCH_LCD_7.h>.

- 800x480 IPS RGB panel, ST7262 driver (confirmed, wiki and demo `EXAMPLE_LCD_H_RES` / `V_RES`).
- RGB timing: 16 MHz pixel clock on the falling edge (`pclk_active_neg = 1`). HSYNC pulse 4, back porch 8, front porch 8. VSYNC pulse 4, back porch 8, front porch 8 (confirmed, demo and ESP32_Display_Panel). The 7B values (24 MHz, HSYNC 162/152/48, VSYNC 45/13/3) are wrong for this panel.
- RGB pins: VSYNC 3, HSYNC 46, DE 5, PCLK 7, no DISP pin. D0 to D15 = 14, 38, 18, 17, 10, 39, 0, 45, 48, 47, 21, 1, 2, 42, 41, 40, that is B3..B7, G2..G7, R3..R7 in RGB565 (confirmed, wiki pin table and demo). The same pins as the 7B.
- I2C SDA is GPIO8, SCL is GPIO9, 400 kHz (confirmed, wiki and demo).
- GT911 touch at I2C `0x5D`, INT on GPIO4, reset through EXIO1. The demo sets `x_max` 800 and `y_max` 480, no swap, no mirror (confirmed).
- CH422G I/O expander. It answers on `0x20` to `0x27` and `0x30` to `0x3f` (confirmed, wiki). Write `0x01` to `0x24` to make IO0..IO7 outputs, then write the output byte to `0x38`, bit n = EXIOn (confirmed, demo). It NACKs a two-byte `{reg, value}` write.
- EXIO1 touch reset, EXIO2 backlight, EXIO3 LCD reset, EXIO4 TF card CS (active low), EXIO5 USB or CAN select, low = USB (confirmed, wiki and demo). The wiki names no use for EXIO0, EXIO6 and EXIO7. The demo leaves them low (its final port value is `0x1E`), and SLOP does the same.
- Touch reset: TP_RST low, INT low, TP_RST high, then the GT911 answers at `0x5D` (confirmed, demo).
- `firmware/controller/main/board_lcd.c` holds the SLOP version. The screen geometry lives in `main/ui_layout.h`. It follows `BOARD_LCD_H_RES` and `BOARD_LCD_V_RES` in `main/board_panel.h`. The host test checks that no box goes past the panel.
- Put the frame buffer in PSRAM. One 800x480 RGB565 frame needs 750 KB.
- The 7B has a CH32V003 expander at `0x24` with a `{reg, value}` protocol. `board_lcd.c` still detects it and logs a warning, because the panel values are the LCD-7's.
- Not yet checked on our unit: the timing on the real panel, and the colours. The first photo showed blue tile backgrounds and white level bars. The pins and the clock edge match the demo, so the channel order cannot differ. The likely cause is camera exposure on a dark screen. Check by eye after the next flash.

### Nodes

- The C3 minis report `Embedded Flash 4MB (XMC)` (confirmed with `esptool flash_id`).
- Some small C3 boards have a weak antenna. If ESP-NOW loses frames at short range, lower the TX power with `esp_wifi_set_max_tx_power` and measure again.

## Find the ports

Run `. ~/esp/esp-idf/export.sh` first in every shell.

```sh
ls /dev/cu.usbmodem* /dev/cu.usbserial* /dev/cu.wchusbserial* 2>/dev/null   # macOS
ls /dev/ttyACM* /dev/ttyUSB* 2>/dev/null                                    # Linux
python -m esptool --port <port> chip_id                                     # chip type and MAC
```

- On Linux, use `/dev/serial/by-id/` paths. `ttyACMn` numbers change after a reset or replug.
- A native USB board shows up as `usb-Espressif_USB_JTAG_serial_debug_unit_<MAC>-if00`, so the path names the board (confirmed). The controller shows up as `usb-1a86_USB_Single_Serial_<serial>-if00`.
- The two ESP32-S3 boards look the same on USB. Tell them apart by MAC. Unplug one board once to learn which MAC is which.
- Write the map to `out/boards.json`, for example `{"bench": {"port": "...", "mac": "...", "chip": "esp32s3"}}`. Git ignores `out/`.
- A port name can change after a replug. Check the MACs again after each replug.

## Build and flash

```sh
idf.py -C firmware/<project> build
idf.py -C firmware/<project> -p <port> flash
```

- `sdkconfig.defaults` sets the target, so `set-target` is not needed.
- A native USB board enters download mode by itself. If the flash cannot connect, hold BOOT, press RESET, release BOOT, and write down that you needed it.
- In the ESP-NOW bring-up all four boards flashed without BOOT, the controller too (the CH343 drives the auto-reset lines). The controller writes slower: about 11 s for a 750 KB app, against 2 to 6 s on native USB.
- `idf.py monitor` needs a terminal. An agent cannot use it. Use `serial_tap.py` instead.
- To flash and check a board from Chrome with esptool-js, use `flash-page/` (see its README). Chrome's port chooser needs a person once per board; after that an agent can reuse the port through `navigator.serial.getPorts()`.

## Read and talk to a board

```sh
python .agents/skills/boards/serial_tap.py <port> 10                                    # every line for 10 s
python .agents/skills/boards/serial_tap.py <port> 300 --grep '@L '                      # bench events only
python .agents/skills/boards/serial_tap.py <port> 5 --send '@C {"id":1,"cmd":"relay","ch":3,"on":false}'  # one command at boot
```

- The ESP-IDF Python environment has `pyserial`. Outside it, run the script with `uvx --with pyserial python`.
- Opening the port resets the board, on native USB and on the CH343 alike (confirmed in the ESP-NOW bring-up: the boot count goes up by one per tap). So every log starts at boot. Start all taps of one test in one command.
- Each printed line starts with the host time in seconds since the tap opened. Each tap has its own zero.
- `serial_tap.py --send` writes its lines right after it opens the port, while the bench still boots. The bytes wait in the USB buffer, and the bench reads them once its command reader starts (confirmed in the relay bring-up: ack after 146 ms of uptime). That suits one command at boot. For commands spread over time, use `bench_cmd.py`.
- `espnow_stats.py` reads the tap logs of one run and prints LEVEL loss per node at the bench and at the controller, and the bench forward delay. See its docstring for the log lines it needs.
- To switch the bench off without a person: `python -m esptool --port <bench> --after no_reset chip_id` leaves it in the ROM bootloader, radio off. `python -m esptool --port <bench> --after hard_reset chip_id` boots it again. esptool 4.x (IDF v5.5) spells these with underscores.

## ESP-NOW

- Wi-Fi needs NVS. `slop_boot_init` is the one place that inits NVS: call it before `slop_espnow_init`.
- Station mode on channel 1, no access point: `esp_wifi_set_mode(WIFI_MODE_STA)`, `esp_wifi_start()`, `esp_wifi_set_channel(1, WIFI_SECOND_CHAN_NONE)`, then `esp_now_init()`.
- The bench adds the broadcast peer `FF:FF:FF:FF:FF:FF` before it sends HELLO.
- Each board adds the bench as a peer after the first bench HELLO. It drops frames from every other MAC.
- HELLO is a broadcast: no ack and no retry. One C3 missed about 20% of bench HELLOs while its unicast frames had no failures. Never forget the bench after a few missed HELLOs.
- The bench forgets every board when it restarts. Each node answers every bench HELLO with its own HELLO, so the bench learns it again within a second. A lost answer heals the same way.
- The node HELLO takes a seq from the node counter. The controller never sees node HELLOs, so its LEVEL seq moves by 2 each second. Its `gap` count is not loss. Measure loss with `espnow_stats.py`.
- The bench binds a node id to the first MAC that sends HELLO for it. Another MAC takes the id only after the bound MAC has been silent for 10 s. The bench then deletes the old peer.
- Known limit: protocol v0 has no authentication. Any board on channel 1 can claim a free node id, or be taken as the bench by a node that has no bench yet. The bench network is a lab demo. Do not run it next to boards you do not own.
- The receive callback runs in the Wi-Fi task. Copy the frame to a queue and return. Do not log or block in the callback.

## Bench serial

Send `@C` commands with `bench_cmd.py`. It keeps one port open, waits for the bench to boot, sends each command, waits for its ack and prints every line:

```sh
python .agents/skills/boards/bench_cmd.py <bench> --cmd '{"cmd":"relay","ch":3,"on":true}' --cmd '{"cmd":"relay","ch":3,"on":false}'
python .agents/skills/boards/bench_cmd.py <bench> --file steps.txt --boot 12 --tail 12   # "<delay_s> <json>" per line
```

It adds an `id` when the JSON has none. It exits 1 if an ack is missing or `ok:false`.

- Set `CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`, so `@L` lines go to the USB port.
- To read `@C` lines, install the driver with `usb_serial_jtag_driver_install`, then call `usb_serial_jtag_vfs_use_driver()` so `printf` goes through the driver too, and read with `usb_serial_jtag_read_bytes` (IDF v5.5, `esp_driver_usb_serial_jtag`). With the driver, a write with no host reading drops after 50 ms instead of blocking.
- The bench answers every `@C` line that has a readable integer `id` with exactly one ack, `ok:false` for bad JSON, an unknown `cmd` or bad arguments. A line with no readable `id` gets no ack, only a free-text warning, because an ack must carry the id the sender waits for.
- Print each `@L` line with one `printf` call that ends in `\n`. Then lines from two tasks never mix.

## Bench faults, pump and SIM

All of it lives in `firmware/bench` (`faults.c`, `sim.c`, `main.c`).

| Command | Effect |
| --- | --- |
| `{"cmd":"fault","kind":"node_down","node":"tank","on":true}` | Drop every frame from the node and every network frame to it. `node` is required. |
| `{"cmd":"fault","kind":"drop","on":true}` | Drop every matching frame. |
| `{"cmd":"fault","kind":"delay","on":true}` | Hold every matching frame 500 ms (`FAULT_DELAY_MS`), then send it. 16 frames at most are held; the next one is dropped and its `act` says `drop`. |
| `{"cmd":"fault","kind":"reorder","on":true}` | Hold one matching frame and send it right after the next matching frame to the same destination. A held frame goes out after 2 s (`FAULT_REORDER_MAX_HOLD_MS`), or when the fault goes off. |
| `{"cmd":"fault","kind":"dup","on":true}` | Send every matching frame twice. |
| `{"cmd":"fault","kind":"power","node":"tank","on":true}` | Switch the node's 5 V feed relay on (tank relay 1, cistern relay 2), so the board loses power. Its USB device disappears; with `on` false it comes back and the node boots in its init state. `node` is `tank` or `cistern`. `clear` restores power. |
| `{"cmd":"fault","kind":"stuck_pump","on":true}` | The pump relay (relay 3) keeps its state: it stops following PUMP_CMD and its timeout. On release the next plant step sets it from the last PUMP_CMD, if that is still fresh. No `node`. |
| `{"cmd":"plant","tank":200,"cistern":800}` | Set the true levels, permille 0..1000: overwrite the `tank` and `cistern` of the plant state. The last PUMP_CMD and its time stay. Boot value 500 and 500, the spec's `init`. |
| `{"cmd":"clear"}` | Turn every fault off. One `fault ... "on":false` line per kind that was on. |

- Every fault is deterministic, so a LARP run can replay it. No fault uses a random number.
- `drop`, `delay`, `reorder` and `dup` take an optional `node`. With it, they match frames from or to that node. Without it, they match every node. The `fault` event repeats `node` when the command had one.
- Network faults apply to LEVEL (node to controller), PUMP_CMD (controller to the bench) and PUMP_STATE (bench to controller). `node_down` also drops the node's HELLO and STATE (`act` `drop`), but the bench still learns the node and counts its seq.
- When several faults match, the first wins: `node_down`, `drop`, `delay`, `reorder`, `dup`.
- The `act` of a `msg` line is decided when the frame arrives. A delayed or reordered frame gets no second line when it goes out.
- SIM never goes through a fault, not even `node_down`: SIM stands for the physical world.
- Relays 1 and 2 feed the 5 V of the tank and the cistern through their NC contacts (`POWER_RELAY_*` in `main/relays.h`; the schematic is not in the repo yet). Only the `power` fault drives them; `@C relay` on 1 or 2 acks `ok` false.
- The pump relay is relay 3 (`PUMP_RELAY` in `main/relays.h`). The generated plant model sets the pump relay every 100 ms plant step: it follows the last PUMP_CMD (0 off, 1 on; another value is ignored) while that command is at most `CMD_TIMEOUT_MS` (1000 ms, `plant.qnt`) old, and drops out after that. So a silent controller (`node_down`, `drop`) stops the pump on its own. The next plant step overrides a manual `@C relay` on channel 3. Use `stuck_pump` to hold the relay.
- The bench sends PUMP_STATE with the real pump relay state to the controller on every change and every 1 s, and prints one `msg` line for it with `src` `bench`.
- Every 100 ms the bench runs one step of the generated plant model (`components/plant`, from `quint/tank_pump/plant.qnt`) with the PUMP_CMD since the last step, the real pump relay state and `stuck_pump` as inputs, sets the pump relay from its output, then sends SIM to tank and cistern and prints one `plant` line. With the pump on, 2 permille per step move from the cistern to the tank (20 per second), until the cistern is empty or the tank is at 1000. `sim.c` and `plant_tick` are glue: no physics and no relay decision there.
- The tank and cistern run their generated logic. `firmware/common/slop_sensor` is the shared glue loop; each project's `main.c` adapts its own `components/logic` to it. The glue steps the logic on every bench message and on a 100 ms tick, sends LEVEL when `Output.send` says so and STATE when the state id changes. Before the first SIM the node has no Input, so it does not step and sends no LEVEL.
- STATE goes out only on a change of state id, so a node sends it once per boot (Boot to Run on the first SIM). A STATE send that fails (bench not known) is retried at the next step. To see it on the bench, open the bench tap first, then reset the nodes.
- Known limit: if SIM stops (bench restart), the node keeps stepping with the last SIM and sends it as LEVEL on the logic's schedule. SIM stands for the physical sensor, so a frozen SIM is a frozen sensor. The glue does not judge staleness; the controller's 3 s freshness rule fires only when LEVEL stops.
- The bench uses one seq counter for HELLO, SIM and PUMP_STATE. So a node counts missed HELLOs from the time between two HELLOs (`hello_missed`), not from their seq.
- `fault_test.steps` in this folder is the hardware test plan for all of the above: `bench_cmd.py <bench> --file .agents/skills/boards/fault_test.steps --boot 12 --tail 12 | tee out/evidence/10/faults.log`. `bench_cmd.py` checks only the acks. Check the `@L` lines against the `#` comments in the file.

## LARP on the boards

`slop larp` replays a LARP script through the bench. It needs every board running the firmware of this branch, and the tank and cistern sending LEVEL within 50 ms of each other.

```sh
python .agents/skills/boards/reset_sensors.py <tank> <cistern>   # boot both sensors together
sleep 3
cargo run -p slop -- larp quint/traces/v1.itf.json --bench <bench>                                    # v2 logic in slop.toml
cargo run -p slop -- --spec quint/tank_pump/system_v1.qnt larp quint/traces/v1.itf.json --bench <bench>  # controller flashed with v1 logic
```

- `--spec` names the node logic on the boards. It must match the controller image, or the verdict compares the wrong logic.
- "the sensors send LEVEL out of step": run `reset_sensors.py` again and retry. It took up to three tries in the first LARP runs.
- The raw serial log goes to `out/larp/<name>.serial.log`. Copy it to the evidence folder before the next run overwrites it.
- LARP resets only the bench. The controller keeps its state, so LARP does not compare the initial state.

## Every firmware project

- `sdkconfig.defaults` sets the target, the flash size and `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`.
- Call `slop_boot_mark_valid()` only after a health condition, never right after init. Nodes and the controller: the bench is learned and one send was acked. Bench: the first HELLO broadcast was sent and the loop ran 5 s. An OTA image that never gets there rolls back at the next reset.
- Use a `partitions.csv` with `otadata`, `ota_0` and `ota_1`, and no `factory` slot. Size the slots for the image. An LVGL image can be larger than 1 MB.
- Commit `sdkconfig.defaults`. Git ignores `sdkconfig`.
- Never run an `espefuse` burn command. Never enable Secure Boot or flash encryption. Use `espefuse --virt` for experiments.
- After a change, flash the board and run one OTA update (rule 6) with `slop ota` (see Serial OTA below).

## Serial OTA

The controller, tank and cistern take a new app over their console port while the app runs (AGENTS.md, Interfaces, Serial OTA). Use the app `.bin` from the build, not `merged.bin`:

```sh
cargo run -p slop -- ota controller --port <port> firmware/controller/build/slop_controller.bin
cargo run -p slop -- ota tank --port <port> firmware/tank/build/slop_tank.bin --log
```

- The bench must run. The health check of a node needs the bench: it learns the bench MAC from HELLO and needs one acked send. Without it the running app may still be `PENDING_VERIFY`, so BEGIN gets `pending_verify`, and the new app never becomes valid and rolls back.
- `slop ota` returns only after the new app printed `@O {"valid":"<slot>"}`. Exit 0: the new slot runs and is valid. Exit 1: the board refused, or rolled back; it runs the old app. Exit 3: the outcome is unknown.
- Run `ota_slot.py --show` only after `slop ota` exits 0, or after the app logs "app marked valid". `--show` resets the board through esptool, and a reset of a `PENDING_VERIFY` app rolls it back.
- After exit 3, check the slot state, but not by opening the port at once: wait 60 s, so a healthy new app has marked itself valid. Then `serial_tap.py` shows `slot=ota_N` and `@O {"valid":...}` after its reset. A new app that is still `PENDING_VERIFY` then rolls back, which leaves the old app running.
- `firmware/common/test_apps/ota_never_valid` is a C3 test app that runs the receiver and never marks itself valid. Send it with `slop ota` to see `pending_verify` and, after a reset, the rollback. It is not node firmware.
- The controller goes through the CH343 at 115200 baud: a 1 MB image takes about 2 minutes. The ESP32-C3 USB Serial/JTAG is native USB and not limited by the baud rate, so it is faster.
- `--log` prints the board's log lines during the transfer, including the receiver's stack high-water mark.
- Never send it to the bench. The server holds the bench port; flash the bench with `idf.py`.
- State in the pull request what you did not test on hardware.

## OTA slot and rollback check

`ota_slot.py` writes an app into the inactive slot over USB and selects it as an OTA would (otadata state `NEW`). It reads the slot offsets from the board's partition table. It is not an OTA transport: the app never receives the image.

```sh
python .agents/skills/boards/ota_slot.py <port> --show                    # otadata entries and states
python .agents/skills/boards/ota_slot.py <port> <app.bin> --dry-run       # print the plan only
python .agents/skills/boards/ota_slot.py <port> <app.bin>                 # write the inactive slot, select it
python .agents/skills/boards/serial_tap.py <port> 15                      # reset: expect slot=ota_N and "app marked valid"
```

- Good case: the bench runs, so the board learns it and marks the new slot valid. `--show` then prints `VALID`.
- Rollback case: hold the bench in its bootloader (`esptool.py -p <bench> --after no_reset chip_id`), select a new slot and reset the board. It boots the new slot and never marks it valid. Reset it again: it boots the old slot, and `--show` prints `ABORTED` for the new entry. Release the bench with `esptool.py -p <bench> --after hard_reset chip_id`.
- The script writes only the inactive slot. It refuses a merged or bootloader image, `--slot` set to the active slot, and a board whose newest entry is still `NEW` or `PENDING_VERIFY` (reset it first).
- Do not use `otatool.py switch_ota_partition` for this. It leaves the state field erased (`UNDEFINED`), so the bootloader never rolls back and the test proves nothing.
- Confirmed on the controller on 2026-12-12: switch to the other slot marked valid; a switch with the bench held rolled back (`ABORTED`), in both directions.

## Evidence

Put these in the issue comment or the pull request:

- Board model, chip, MAC, port name, and the USB type (native or a bridge chip).
- Image size and flash time.
- The exact commands you ran.
- The numbers the issue asks for, for example loss and delay, with a short raw `@L` sample.
- What failed, and the fix.
