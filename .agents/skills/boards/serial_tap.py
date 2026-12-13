"""Read a board's serial port for a fixed time, optionally after sending lines.

Usage: python serial_tap.py <port> <seconds> [--send '<line>' ...] [--grep <prefix>]
"""

import argparse
import sys
import time

import serial


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("port")
    p.add_argument("seconds", type=float)
    p.add_argument("--baud", type=int, default=115200)
    p.add_argument("--send", action="append", default=[])
    p.add_argument("--grep", default="")
    a = p.parse_args()

    s = serial.Serial()
    s.port, s.baudrate, s.timeout = a.port, a.baud, 0.2
    # Opening the port still resets the board, on native USB and on the CH343 alike
    # (see SKILL.md), so every log starts at boot.
    s.dtr = False
    s.rts = False
    s.open()

    for line in a.send:
        s.write(line.encode() + b"\n")

    start = time.monotonic()
    buf = b""
    while time.monotonic() - start < a.seconds:
        buf += s.read(4096)
        *lines, buf = buf.split(b"\n")
        for raw in lines:
            text = raw.decode(errors="replace").rstrip("\r")
            if text.startswith(a.grep):
                print(f"{time.monotonic() - start:9.3f} {text}", flush=True)
    s.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
