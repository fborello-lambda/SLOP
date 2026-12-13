// Fixed texts of the controller screen; host_test/test_ui_layout.c measures each against its box.
#pragma once

// Header.
#define TXT_HDR_TITLE   "SLOP CONTROLLER"  // f16
#define TXT_HDR_TEAM    "MINGA"            // f20, centred in the header on every page
#define TXT_HDR_CHIP    "DISPLAY ONLY"     // chip, f16
#define TXT_OTA_FMT     "OTA %d%%"         // chip, f16; takes the uptime slot while an OTA runs
#define TXT_OTA_MAX     "OTA 100%"
#define TXT_UPTIME_MAX  "up 99999 h"       // f16, the widest ui_fmt_dur uptime (UI_DUR_MAX_H)
#define TXT_FAULTS_MAX  "9 WARNINGS"       // chip, f16, the widest ui_fault_summary text

// STATUS page.
#define TXT_AGE_KEY     "AGE"              // f16
#define TXT_BADGE_FROM  "badge: %s"        // f16, %s is the <node>_fresh output name
#define TXT_BADGE_NONE  "badge: no fresh output"
#define TXT_MODE_KEY    "MODE (state %u)"  // f16
#define TXT_OUT_KEY     "OUTPUTS"          // f16
#define TXT_CMD_KEY     "PUMP_CMD SENT"    // f16
#define TXT_REL_KEY     "PUMP_STATE"       // f16

// FAULTS page.
#define TXT_FAULT_NOTE                                                                  \
    "What reaches this board only. Faults come from the bench; this list shows their " \
    "effect."

// NETWORK page. Keys of the BENCH LINK rows (f16), in row order.
enum {
    LK_STATE, LK_MAC, LK_RSSI, LK_TXOK, LK_TXFAIL, LK_FOREIGN, LK_LEARNED, LK_HELLO,
    LK_MISSED, LK_SENT, LK_COUNT
};
#define TXT_LINK_KEYS                                                                       \
    {"STATE", "MAC", "RSSI", "TX OK", "TX FAIL", "RX FOREIGN", "BENCH LEARNED", "HELLO RX", \
     "HELLO MISSED", "PUMP_CMD SENT"}
#define TXT_SRC_HEADS {"RX", "GAPS", "DUP", "SEQ", "AGE"}  // f16
#define TXT_SRC_BENCH "BENCH"                              // f20, after the node rows
#define TXT_SRC_NOTE                                                                       \
    "GAPS: seq numbers this board did not see. Node HELLOs take a seq too and go only to " \
    "the bench, so about one gap per LEVEL is normal. BENCH counts PUMP_STATE frames. "     \
    "AGE: time since the newest LEVEL, or PUMP_STATE for BENCH."

// ABOUT page. Keys of the FIRMWARE and BOARD rows (f16), in row order.
enum { AF_VERSION, AF_BUILT, AF_IDF, AF_SLOT, AF_BOOTS, AF_RESET, AF_COUNT };
#define TXT_FW_KEYS {"VERSION", "BUILT", "ESP-IDF", "RUNNING SLOT", "BOOT COUNT", "RESET REASON"}
enum { AB_CHIPID, AB_CHIP, AB_UP, AB_HEAP, AB_HEAP_MIN, AB_PSRAM, AB_COUNT };
#define TXT_BOARD_KEYS                                                                    \
    {"CHIP ID", "CHIP", "UPTIME", "INTERNAL FREE", "INTERNAL MIN", "PSRAM FREE"}
#define TXT_ABOUT_NOTE                                                                     \
    "This screen shows values only. It has no control that changes an output. Safety " \
    "decisions come only from the generated logic."
