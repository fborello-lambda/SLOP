"""Reset several ESP32-C3 sensor boards at the same moment, for `slop larp`.

Usage: python reset_sensors.py <port> [<port> ...]

Why: `slop larp` needs the tank and cistern to send LEVEL within half a tick
(50 ms) of each other. A sensor takes its LEVEL phase from the first SIM after
it boots, so two sensors that boot together share a phase, and two that boot
apart usually do not. `slop larp` stops with "the sensors send LEVEL out of
step" when they drift apart: run this, wait about 3 s, then run `slop larp`
again. Wait the full 3 s: a sensor still booting when the first SIM comes
misses it and takes another phase.

How: on the ESP32-C3 USB Serial/JTAG port, RTS high holds the chip in reset
and RTS low releases it. DTR stays low, so the chip boots from flash, never
into the ROM download mode.

It does NOT: flash, read the log, or check that the boards booted. Use
`serial_tap.py` for that. Never point it at the bench: `slop larp` resets the
bench itself when it opens its port.
"""

import sys
import time

import serial


def main() -> int:
    ports = sys.argv[1:]
    if not ports:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    links = []
    for port in ports:
        s = serial.Serial()
        s.port, s.baudrate = port, 115200
        s.dtr = False
        s.rts = False
        s.open()
        links.append(s)
    for s in links:
        s.rts = True  # EN low: hold in reset
    time.sleep(0.1)
    for s in links:
        s.rts = False  # EN high: boot from flash
    for s in links:
        s.close()
    print(f"reset {len(links)} boards")
    return 0


if __name__ == "__main__":
    sys.exit(main())
