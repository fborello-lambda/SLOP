#!/bin/sh
# One command from a clean checkout: clone upstream at the audited commit, build the real
# control loop twice (as is, and with fix.diff), run six scenarios on each, check exit codes.
# Needs: git, patch, a Rust toolchain (CARGO=cargo or CARGO="cargo +1.94"). About 100 s.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
PIN=2633e79616ae5fda778031dcb8da079e8c1754e0
CARGO=${CARGO:-cargo}
W=$HERE/work
mkdir -p "$W" "$HERE/logs"
if [ ! -d "$W/reflow-oven/.git" ]; then
  git clone --quiet https://github.com/laenzlinger/reflow-oven.git "$W/reflow-oven"
fi
git -C "$W/reflow-oven" checkout --quiet "$PIN"
[ -z "$(git -C "$W/reflow-oven" status --porcelain)" ] || { echo "upstream clone is not clean" >&2; exit 2; }
# The fixed copy is a separate directory. The upstream clone is never edited.
rm -rf "$W/fixed" && mkdir -p "$W/fixed/firmware" && cp -R "$W/reflow-oven/firmware/src" "$W/fixed/firmware/src"
patch -s -p1 -d "$W/fixed" < "$HERE/fix.diff"
cd "$HERE"
./gen.sh "$W/reflow-oven/firmware/src" upstream src/main.rs
./gen.sh "$W/fixed/firmware/src" fixed src/main_fixed.rs
$CARGO build --quiet
# Expected exit code per scenario. 1 = unsafe, 0 = safe. Controls and the fixed build must be 0.
# fault_pin_low is 0 on upstream too: a frozen LOW pin is safe. Which level freezes depends on the
# 2 s PWM phase at the instant of the fault, and the harness picks the phase on purpose.
expect_upstream() { case $1 in fault_pin_high|stop_fault|sim_hot) echo 1;; *) echo 0;; esac; }
SCEN="fault_pin_high fault_pin_low stop_fault stop_ok sim_hot control_hot"
for b in reflow-harness reflow-harness-fixed; do
  for s in $SCEN; do
    ( rc=0; ./target/debug/$b $s > "logs/$b.$s.log" 2>&1 || rc=$?; echo $rc > "logs/$b.$s.exit" ) &
  done
done
wait
bad=0
printf "%-22s %-16s %-4s %-4s %s\n" BINARY SCENARIO GOT WANT RESULT
for b in reflow-harness reflow-harness-fixed; do
  for s in $SCEN; do
    got=$(cat "logs/$b.$s.exit")
    if [ "$b" = reflow-harness ]; then want=$(expect_upstream "$s"); else want=0; fi
    [ "$got" = "$want" ] || bad=1
    printf "%-22s %-16s %-4s %-4s %s\n" "$b" "$s" "$got" "$want" "$(grep '^RESULT' "logs/$b.$s.log" | sed 's/RESULT scenario=[a-z_]* //')"
  done
done
[ $bad = 0 ] && echo "OK: upstream is unsafe in 3 scenarios, the fixed copy is safe in all 6" || { echo "MISMATCH" >&2; exit 1; }
