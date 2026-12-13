#!/usr/bin/env bash
# Host test of slop_msg.h and slop_seq.h. Needs only a C compiler (cc).
# It checks the 6-byte frame against the ESP-NOW table in AGENTS.md, the seq gap rule,
# and that a second system can replace slop_system.h.
# It does not test ESP-NOW or any board: it runs on the laptop.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
inc="$here/../include"
cc="${CC:-cc}"
if ! command -v "$cc" >/dev/null; then
  echo "skip: slop_msg host test: $cc not found"
  exit 0
fi
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
flags=(-std=c11 -Wall -Wextra -Werror)

"$cc" "${flags[@]}" -I "$inc" "$here/test_slop_msg.c" -o "$out/test_slop_msg"
"$out/test_slop_msg"

# SLOP_SYSTEM_HEADER swaps the demo table for another system.
"$cc" "${flags[@]}" -I "$here/alt" -I "$inc" -DSLOP_SYSTEM_HEADER='"thermostat_system.h"' \
  "$here/test_alt_system.c" -o "$out/test_alt"
"$out/test_alt"
