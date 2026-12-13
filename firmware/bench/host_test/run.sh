#!/usr/bin/env bash
# Host test of bench_proto, faults (power fault to relay map, clear), sim, and the copied plant model. Needs only a C compiler (cc).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bench="$here/.."
main_dir="$bench/main"
plant_dir="$bench/components/plant"
msg_inc="$bench/../common/slop_msg/include"

cc="${CC:-cc}"
if ! command -v "$cc" >/dev/null; then
  echo "skip: bench host test: $cc not found"
  exit 0
fi

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
flags=(-std=c11 -Wall -Wextra -Werror)

"$cc" "${flags[@]}" \
  -I "$here/stub" -I "$main_dir" -I "$plant_dir" -I "$msg_inc" \
  "$here/test_bench.c" "$main_dir/bench_proto.c" "$main_dir/faults.c" "$main_dir/sim.c" "$plant_dir/plant.c" \
  -o "$out/test_bench"
"$out/test_bench"
