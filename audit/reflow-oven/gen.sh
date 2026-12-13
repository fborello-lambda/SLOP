#!/bin/sh
# gen.sh <upstream_firmware_src_dir> <link_name> <out_main.rs>
# Builds a harness main from the real upstream control loop. Upstream lines are located by
# anchor text, copied verbatim, and never edited. It fails if an anchor is missing.
set -eu
SRC=$1; LINK=$2; OUTF=$3
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$HERE/src
mkdir -p "$OUT"; ln -sfn "$SRC" "$OUT/$LINK"
M=$SRC/main.rs
ln_of() { n=$(grep -n -F -x -- "$1" "$M" | head -1 | cut -d: -f1); [ -n "$n" ] || { echo "anchor not found in main.rs: $1" >&2; exit 1; }; echo "$n"; }
STATE=$(ln_of '    let state: SharedState = Arc::new(Mutex::new(OvenState::default()));')
SIM=$(ln_of '    let mut sim_sensor = SimulatedSensor::new();')
SSR=$(ln_of '    let mut ssr = Ssr::new(ssr_pin, 2000);')
LASTPH=$(ln_of '    let mut last_phase = Phase::Idle;')
LOOP=$(ln_of '    loop {')
ENUM=$(ln_of 'enum Cmd {')
BODY_END=$((ENUM-4)); LOOP_END=$((ENUM-3)); ENUM_END=$((ENUM+5))
[ "$(sed -n "${LOOP_END}p" "$M")" = '    }' ] || { echo "loop end not where expected" >&2; exit 1; }
[ "$(sed -n "${ENUM_END}p" "$M")" = '}' ] || { echo "enum end not where expected" >&2; exit 1; }
W=$SRC/web.rs
W1=$(grep -n -F -x '#[derive(Clone, Serialize)]' "$W" | head -1 | cut -d: -f1)
W2=$(grep -n -F -x 'pub type SharedHistory = Arc<Mutex<History>>;' "$W" | head -1 | cut -d: -f1)
[ -n "$W1" ] && [ -n "$W2" ] || { echo "web.rs anchors missing" >&2; exit 1; }
sed -n "${W1},${W2}p" "$W" > "$OUT/web_types.rs.inc"
{
  sed "s#@LINK@#$LINK#g" "$HERE/header.rs.part"
  echo "// ---- upstream main.rs $ENUM-$ENUM_END (Cmd), verbatim ----"
  sed -n "${ENUM},${ENUM_END}p" "$M"
  echo; echo "fn run(scn: &str) -> anyhow::Result<bool> {"
  echo "    // ---- upstream main.rs $STATE-$((STATE+2)), verbatim ----"
  sed -n "${STATE},$((STATE+2))p" "$M"
  echo "    // ---- harness: hardware constructors replaced by shims ----"
  echo "    let mut real_sensor = Max31855::new(SpiDeviceDriver::new_stub());"
  echo "    let mut status_led = led::StatusLed;"
  echo "    // ---- upstream main.rs $SIM-$((SIM+1)), verbatim ----"
  sed -n "${SIM},$((SIM+1))p" "$M"
  echo "    let ssr_pin = PinDriver::output(Gpio5)?;"
  echo "    // ---- upstream main.rs $SSR-$LASTPH, verbatim ----"
  sed -n "${SSR},${LASTPH}p" "$M"
  cat "$HERE/driver_open.rs.part"
  echo "        // ---- upstream main.rs $((LOOP+1))-$BODY_END, verbatim: one pass of the control loop ----"
  echo "        // The enclosing 'for' stands for upstream 'loop', so its 'continue' ends the pass."
  echo "        for _pass in 0..1 {"
  sed -n "$((LOOP+1)),${BODY_END}p" "$M"
  echo "        }"
  cat "$HERE/driver_close.rs.part"
  echo "    Ok(unsafe_)"; echo "}"
  cat "$HERE/tail.rs.part"
} > "$OUTF"
echo "built $OUTF (loop body main.rs:$((LOOP+1))-$BODY_END)"
