#!/bin/sh
# Build and run the host tests of the serial OTA receiver on the laptop: the frame parser
# (test_frame.c, on the vectors that cli/src/ota.rs also checks) and the session state machine
# (test_session.c, with a fake port). Needs only a C compiler, no ESP-IDF. It does not test the
# console driver, the real flash writes or esp_ota_end: the hardware run does.
# `cargo test` runs this script (cli/tests/ota.rs).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
cc=${CC:-cc}
flags="-std=c11 -Wall -Wextra -Werror -pedantic -Wconversion -Wshadow -I$here/../include"
$cc $flags "$here/test_frame.c" "$here/../slop_ota_frame.c" -o "$out/test_frame"
$cc $flags "$here/test_session.c" "$here/../slop_ota_session.c" "$here/../slop_ota_frame.c" \
    -o "$out/test_session"
"$out/test_frame" "$here/vectors.txt"
"$out/test_session"
