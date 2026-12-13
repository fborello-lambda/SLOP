"""Loss and delay of LEVEL frames from serial_tap.py logs of one ESP-NOW run.

Usage:
  python espnow_stats.py --bench bench.log --controller controller.log \
      --node tank=tank.log --node cistern=cistern.log [--tail 3]

Reads the lines the ESP-NOW bring-up firmware prints:
  node        "tx LEVEL seq=N val=V"
  bench       '@L {"ev":"msg","src":"tank","type":"LEVEL","seq":N,...}' and "stats ... delay_us min/avg/max=a/b/c"
  controller  "rx LEVEL src=tank seq=N val=V gap=G"

Start all taps in one command. serial_tap.py resets each board when it opens the port,
so every log starts at boot and seq starts near 0 in every log. The seq is 8 bits and
wraps after 256 frames, so the script unwraps it in order of arrival. A step back (a forward
step of 128 or more) is a duplicate or a reordered frame: it is mapped to the older seq and
does not move the unwrap position. The script reports how many it saw. The node HELLO also
takes a seq, so LEVEL seq can move by 2: the script compares sets of seq, not gaps.
At the bench, only `act=fwd` counts as delivered to the controller path; `act=drop` (for
example before the bench learned the controller) is reported on its own.
Frames sent in the last --tail seconds of a node log are not counted: the other taps
may have closed before they arrived.

It does not measure end-to-end delay: each tap has its own time base.
"""

import argparse
import json
import re
import sys

TS = re.compile(r"^\s*(\d+\.\d+) (.*)$")
TX = re.compile(r"tx LEVEL seq=(\d+)")
RX = re.compile(r"rx LEVEL src=(\w+) seq=(\d+)")
DELAY = re.compile(r"stats up=(\d+)s.* fwd=(\d+) delay_us min/avg/max=(\d+)/(\d+)/(\d+) send_fail=(\d+)")


def lines(path):
    with open(path, errors="replace") as f:
        for raw in f:
            m = TS.match(raw)
            if m:
                yield float(m.group(1)), m.group(2)


class Unwrap:
    def __init__(self):
        self.last = None
        self.back = 0  # duplicate or reordered frames

    def __call__(self, seq):
        if self.last is None:
            self.last = seq
            return seq
        step = (seq - self.last) % 256
        if step == 0 or step >= 128:
            self.back += 1
            return self.last + step - (256 if step else 0)
        self.last += step
        return self.last


def node_tx(path):
    out, un = [], Unwrap()
    for t, text in lines(path):
        m = TX.search(text)
        if m:
            out.append((t, un(int(m.group(1)))))
    return out, un.back


def bench_rx(path):
    """Unwrapped LEVEL seq per source at the bench, split by act: {src: {act: set}}."""
    seqs, un = {}, {}
    delay = None
    for _, text in lines(path):
        if text.startswith("@L "):
            try:
                e = json.loads(text[3:])
            except ValueError:
                continue
            if e.get("ev") == "msg" and e.get("type") == "LEVEL":
                u = un.setdefault(e["src"], Unwrap())
                act = e.get("act", "fwd")
                seqs.setdefault(e["src"], {}).setdefault(act, set()).add(u(e["seq"]))
        m = DELAY.search(text)
        if m:
            delay = m.groups()
    return seqs, delay


def controller_rx(path):
    seqs, un = {}, {}
    for _, text in lines(path):
        m = RX.search(text)
        if m:
            u = un.setdefault(m.group(1), Unwrap())
            seqs.setdefault(m.group(1), set()).add(u(int(m.group(2))))
    return seqs


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--bench", required=True)
    p.add_argument("--controller", required=True)
    p.add_argument("--node", action="append", required=True, help="name=log")
    p.add_argument("--tail", type=float, default=3.0)
    a = p.parse_args()

    bench, delay = bench_rx(a.bench)
    ctrl = controller_rx(a.controller)
    for spec in a.node:
        name, path = spec.split("=", 1)
        tx, back = node_tx(path)
        end = tx[-1][0] - a.tail if tx else 0
        sent = {s for t, s in tx if t <= end}
        if not sent:
            print(f"{name}: no tx LEVEL lines before the last {a.tail:.0f} s")
            continue
        span = end - tx[0][0]
        acts = bench.get(name, {})
        fwd = sent & acts.get("fwd", set())
        drop = sent & acts.get("drop", set())
        seen_b = sent & set().union(*acts.values()) if acts else set()
        c = sent & ctrl.get(name, set())
        lost_b = len(sent) - len(seen_b)
        lost_c = len(sent) - len(c)
        print(
            f"{name}: sent={len(sent)} over {span:.0f} s"
            f" | bench rx={len(seen_b)} (fwd={len(fwd)} drop={len(drop)})"
            f" lost={lost_b} ({100 * lost_b / len(sent):.2f}%)"
            f" | controller rx={len(c)} lost={lost_c} ({100 * lost_c / len(sent):.2f}%)"
            + (f" | WARNING {back} node seq steps back" if back else "")
        )
    if delay:
        up, fwd, lo, avg, hi, fail = delay
        print(f"bench forward delay (last stats, up={up} s, fwd={fwd}): min/avg/max {lo}/{avg}/{hi} us, send_fail={fail}")
    else:
        print("bench: no stats line")
    return 0


if __name__ == "__main__":
    sys.exit(main())
