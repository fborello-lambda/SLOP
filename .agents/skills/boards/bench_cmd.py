"""Send `@C` commands to the bench over time, in one serial session, and log every line.

Usage:
  python bench_cmd.py <port> --file <script> [--boot 3] [--tail 5] [--ack-timeout 2]
  python bench_cmd.py <port> --cmd '<json>' [--cmd '<json>' ...] [--gap 1]

Script file: one step per line, `<delay_s> <json>`, `<delay_s> -` (only wait) or
`<delay_s> raw <text>` (send the text as is, wait for no ack, for malformed-line tests).
`#` starts a comment. The delay runs before the step. The script gives each command
its `id` unless the JSON has one. Example:
  0   {"cmd":"relay","ch":3,"on":true}
  1   {"cmd":"relay","ch":3,"on":false}
  30  -

Why this exists: opening the port resets the bench (native USB Serial/JTAG), so a test
that sends commands minutes apart must keep one port open. serial_tap.py --send writes
everything at once, before it reads.

- Waits `--boot` seconds after opening, so the bench is up before the first command.
- Prints every received line with host seconds since the port opened, like serial_tap.py.
- Waits for the `@L` ack with the same id, up to `--ack-timeout` s. Prints a `#` summary line.
- Exit code 1 if any ack is missing or ok:false.
It does NOT check relay events or parse anything but acks.
"""

import argparse
import json
import sys
import time

import serial


class Tap:
    def __init__(self, port: str) -> None:
        self.s = serial.Serial()
        self.s.port, self.s.baudrate, self.s.timeout = port, 115200, 0.05
        self.s.dtr = False
        self.s.rts = False
        self.s.open()
        self.t0 = time.monotonic()
        self.buf = b""

    def now(self) -> float:
        return time.monotonic() - self.t0

    def pump(self, seconds: float, want_id=None):
        """Read and print lines for up to `seconds`. Return the ack dict for want_id."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.buf += self.s.read(4096)
            # One line at a time: lines after the ack stay in buf for the next call. Taking
            # every line of the read and returning at the ack lost the rest of that read.
            while b"\n" in self.buf:
                raw, self.buf = self.buf.split(b"\n", 1)
                text = raw.decode(errors="replace").rstrip("\r")
                print(f"{self.now():9.3f} {text}", flush=True)
                if want_id is not None and text.startswith("@L "):
                    try:
                        ev = json.loads(text[3:])
                    except ValueError:
                        continue
                    if ev.get("ev") == "ack" and ev.get("id") == want_id:
                        return ev
        return None

    def send(self, line: str) -> None:
        print(f"{self.now():9.3f} > {line}", flush=True)
        self.s.write(line.encode() + b"\n")


def load_steps(a) -> list:
    steps = []
    if a.file:
        with open(a.file) as f:
            for raw in f:
                raw = raw.split("#", 1)[0].strip()
                if not raw:
                    continue
                delay, _, body = raw.partition(" ")
                body = body.strip()
                if body == "-":
                    steps.append((float(delay), None))
                elif body.startswith("raw "):
                    steps.append((float(delay), body[4:]))
                else:
                    steps.append((float(delay), json.loads(body)))
    for i, c in enumerate(a.cmd):
        steps.append((0.0 if i == 0 else a.gap, json.loads(c)))
    return steps


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("port")
    p.add_argument("--file")
    p.add_argument("--cmd", action="append", default=[])
    p.add_argument("--gap", type=float, default=1.0)
    p.add_argument("--boot", type=float, default=3.0)
    p.add_argument("--tail", type=float, default=2.0)
    p.add_argument("--ack-timeout", type=float, default=2.0)
    a = p.parse_args()

    steps = load_steps(a)
    tap = Tap(a.port)
    tap.pump(a.boot)
    next_id, sent, ok, bad, missing = 1, 0, 0, 0, 0
    for delay, cmd in steps:
        tap.pump(delay)
        if cmd is None:
            continue
        if isinstance(cmd, str):
            tap.send(cmd)
            continue
        if "id" not in cmd:
            cmd = {"id": next_id, **cmd}
        next_id = max(next_id, int(cmd["id"])) + 1
        tap.send("@C " + json.dumps(cmd, separators=(",", ":")))
        sent += 1
        t_send = tap.now()
        ack = tap.pump(a.ack_timeout, want_id=cmd["id"])
        if ack is None:
            missing += 1
            print(f"{tap.now():9.3f} # no ack for id {cmd['id']}", flush=True)
        elif ack.get("ok") is True:
            ok += 1
            print(f"{tap.now():9.3f} # ack id {cmd['id']} ok in {tap.now() - t_send:.3f} s",
                  flush=True)
        else:
            bad += 1
            print(f"{tap.now():9.3f} # ack id {cmd['id']} ok:false", flush=True)
    tap.pump(a.tail)
    print(f"{tap.now():9.3f} # sent={sent} ok={ok} not_ok={bad} no_ack={missing}", flush=True)
    tap.s.close()
    return 0 if bad == 0 and missing == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
