#!/usr/bin/env python3
"""Test the OTA slot switch and rollback on a board, over USB.

It writes an app image into the inactive OTA slot and selects it the way
esp_ota_set_boot_partition() does when rollback is on: a new otadata entry
with state ESP_OTA_IMG_NEW. On the next reset the bootloader boots that slot
as PENDING_VERIFY. If the app calls slop_boot_mark_valid() the slot stays.
If the board resets before that, the bootloader marks it ABORTED and boots the
old slot again.

    ota_slot.py <port> <app.bin>              # write + select the inactive slot
    ota_slot.py <port> <app.bin> --slot 0     # force a slot
    ota_slot.py <port> <app.bin> --dry-run    # print the plan, write nothing
    ota_slot.py <port> --show                 # print otadata only

Run it inside the ESP-IDF env (`. ~/esp/esp-idf/export.sh`) for esptool.py.
The board stays in its bootloader afterwards; reset it (serial_tap.py does).

Traps it handles:
- Slot offsets differ per board (S3 boards: 4 MB slots, C3 nodes: smaller).
  The script reads them from the board's partition table (at --pt-offset,
  default 0x8000, the ESP-IDF default).
- It only ever writes the inactive slot. It refuses when the newest entry is
  still NEW or PENDING_VERIFY (a switch that was never confirmed): writing
  again would overwrite the last good image and leave nothing to roll back to.
  Reset the board first, or reflash it.
- `otatool.py switch_ota_partition` writes seq and CRC but leaves the state
  field erased (UNDEFINED). The bootloader then never does a rollback, so the
  test passes without testing anything. This script writes state NEW.

What it does NOT do:
- It is not an OTA transport. The app never receives the image; esptool writes
  flash from the ROM bootloader. The `slop ota` item of slice B owns the
  real OTA path.
- It never touches eFuses, the bootloader or the partition table.
"""
import argparse
import binascii
import os
import struct
import subprocess
import sys
import tempfile

PT_LEN = 0xC00
SECTOR = 0x1000
NEW, UNDEF = 0x0, 0xFFFFFFFF
STATES = {0: "NEW", 1: "PENDING_VERIFY", 2: "VALID", 3: "INVALID", 4: "ABORTED", UNDEF: "UNDEFINED"}


def crc(seq):
    return binascii.crc32(struct.pack("<I", seq), 0xFFFFFFFF) & 0xFFFFFFFF


def esptool(base, args):
    cmd = ["esptool.py"] + base + args
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL)


def read(base, addr, size, tmp, name):
    path = os.path.join(tmp, name)
    esptool(base, ["read_flash", hex(addr), hex(size), path])
    return bytearray(open(path, "rb").read())


def parse_pt(blob):
    """Return {label: (type, subtype, offset, size)} from a partition table."""
    parts = {}
    for off in range(0, len(blob), 32):
        magic, ptype, sub, offset, size, label, _flags = struct.unpack_from("<HBBII16sI", blob, off)
        if magic != 0x50AA:
            break
        parts[label.rstrip(b"\0").decode()] = (ptype, sub, offset, size)
    return parts


def parse_otadata(blob):
    ents = []
    for i in range(2):
        seq, _label, state, c = struct.unpack_from("<I20sII", blob, i * SECTOR)
        ents.append((seq, state, seq != UNDEF and c == crc(seq)))
    return ents


def show(ents):
    for i, (seq, st, ok) in enumerate(ents):
        slot = f"ota_{(seq - 1) % 2}" if ok else "-"
        used = ok and st not in (3, 4)
        print(f"otadata[{i}] seq={seq:#x} slot={slot} state={STATES.get(st, hex(st))} {'active candidate' if used else 'ignored by bootloader'}")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("port")
    ap.add_argument("app", nargs="?")
    ap.add_argument("--slot", type=int, choices=[0, 1])
    ap.add_argument("--baud", default="921600")
    ap.add_argument("--pt-offset", type=lambda x: int(x, 0), default=0x8000)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--show", action="store_true")
    a = ap.parse_args()
    if not a.show and not a.app:
        ap.error("app.bin is required unless --show")

    base = ["-p", a.port, "-b", a.baud, "--after", "no_reset"]
    tmp = tempfile.mkdtemp()
    parts = parse_pt(read(base, a.pt_offset, PT_LEN, tmp, "pt.bin"))
    by_sub = {sub: (label, off, size) for label, (t, sub, off, size) in parts.items() if t == 0}
    ota_data = next(((off, size) for t, sub, off, size in parts.values() if t == 1 and sub == 0), None)
    if ota_data is None or 0x10 not in by_sub or 0x11 not in by_sub:
        sys.exit(f"refusing: board has no otadata + ota_0 + ota_1 partitions ({sorted(parts)})")
    n_slots = sum(1 for t, sub, _o, _s in parts.values() if t == 0 and 0x10 <= sub <= 0x1F)
    if n_slots != 2:
        sys.exit(f"refusing: {n_slots} OTA app slots; this script handles exactly 2")
    otadata_addr = ota_data[0]

    blob = read(base, otadata_addr, 2 * SECTOR, tmp, "otadata.bin")
    ents = parse_otadata(blob)
    show(ents)
    if a.show:
        return 0

    # Same rule as esp_ota_set_boot_partition(): the active entry is the highest
    # seq with a good CRC and a state other than INVALID or ABORTED. The new
    # entry goes to the other sector, with a seq above the active one.
    valid = [(seq, i) for i, (seq, st, ok) in enumerate(ents) if ok and st not in (3, 4)]
    top_seq, top_i = max(valid) if valid else (0, 1)
    if valid and ents[top_i][1] in (0, 1):
        sys.exit(f"refusing: otadata[{top_i}] is {STATES[ents[top_i][1]]}, not confirmed yet. "
                 "Reset the board so it is marked VALID or ABORTED, then run again.")
    running = (top_seq - 1) % 2 if valid else 0
    slot = a.slot if a.slot is not None else 1 - running
    if valid and slot == running:
        sys.exit(f"refusing: ota_{slot} holds the active image; writing it leaves nothing to roll back to")
    seq = top_seq + 1
    if (seq - 1) % 2 != slot:  # the bootloader maps seq to slot as (seq - 1) % 2
        seq += 1
    dst = 1 - top_i

    label, addr, size = by_sub[0x10 + slot]
    app_size = os.path.getsize(a.app)
    # An app image starts with 0xE9 and has esp_app_desc_t (magic 0xABCD5432)
    # right after the image header and first segment header, at byte 32.
    # A bootloader or a merged image (bootloader at 0x0) fails this check.
    with open(a.app, "rb") as f:
        head = f.read(36)
    if len(head) < 36 or head[0] != 0xE9 or struct.unpack_from("<I", head, 32)[0] != 0xABCD5432:
        sys.exit(f"refusing: {a.app} is not an app image (merged or bootloader image?)")
    if app_size > size:
        sys.exit(f"refusing: {a.app} is {app_size} B, {label} holds {size} B")

    blob[dst * SECTOR:(dst + 1) * SECTOR] = b"\xff" * SECTOR
    struct.pack_into("<I20sII", blob, dst * SECTOR, seq, b"\xff" * 20, NEW, crc(seq))
    new = os.path.join(tmp, "otadata-new.bin")
    open(new, "wb").write(blob)
    print(f"plan: write {a.app} ({app_size} B) to {label} @ {addr:#x}; otadata[{dst}] seq={seq:#x} state=NEW")
    if a.dry_run:
        return 0
    esptool(base, ["write_flash", hex(addr), a.app, hex(otadata_addr), new])
    print("done; reset the board to boot the new slot")
    return 0


if __name__ == "__main__":
    sys.exit(main())
