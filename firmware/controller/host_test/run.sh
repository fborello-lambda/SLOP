#!/bin/sh
# Host tests of the controller screen: needs only a C compiler, no ESP-IDF, no LVGL.
# - test_ui_logic: main/ui_logic.c, linked with the generated components/logic/logic.c.
# - test_ui_layout: main/ui_layout.h boxes and main/ui_text.h widths (font_widths.h).
# - geometry gate: pages place widgets by ui_layout.h names only.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cc=${CC:-cc}
if ! command -v "$cc" >/dev/null 2>&1; then
    echo "SKIP: no C compiler ($cc) on PATH"
    exit 0
fi
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
common="$here/../../common"
set -- -std=c11 -Wall -Wextra -Werror -I"$here/../main" -I"$here/../components/logic" \
    -I"$common/slop_msg/include"
"$cc" "$@" "$here/test_ui_logic.c" "$here/../main/ui_logic.c" \
    "$here/../components/logic/logic.c" -o "$out/test_ui_logic"
"$cc" "$@" "$here/test_ui_layout.c" "$here/../main/ui_logic.c" \
    -o "$out/test_ui_layout"
"$out/test_ui_logic"
"$out/test_ui_layout"

# A position or size in main/ui*.c must be a ui_layout.h name, so test_ui_layout covers it.
# Flags a digit 1-9 on a line that places or sizes a widget, after it drops strings,
# identifiers and counts ("2 * GUTTER"). One line at a time: continuation lines are not checked.
awk '/(lv_obj_(set_pos|set_size|set_width|set_height|set_x|set_y|align)|ui_(text|box|tile|kv|badge))\(/ {
        s = $0
        gsub(/"[^"]*"/, "", s)
        gsub(/[0-9]+ *\* *[A-Za-z_]/, "", s)
        gsub(/[A-Za-z_][A-Za-z_0-9]*/, "", s)
        if (s ~ /[1-9]/) { print FILENAME ":" FNR ": pixel literal: " $0; bad = 1 }
    }
    END { exit bad }' "$here"/../main/ui*.c
echo "geometry gate: no pixel literals in main/ui*.c"
