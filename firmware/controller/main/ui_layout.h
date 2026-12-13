// Screen geometry in pixels; no LVGL, so host_test/test_ui_layout.c checks every box.
#pragma once

#include "board_panel.h"
#include "ui_logic.h"

// Line heights of the four fonts (Montserrat 16, 20, 28, 48).
#define LH_F16 18
#define LH_F20 22
#define LH_F28 30
#define LH_F48 52

// Screen frame: a header strip, the page area and the tab bar, top to bottom.
#define SCR_W    BOARD_LCD_H_RES
#define SCR_H    BOARD_LCD_V_RES
#define HDR_H    48
#define TAB_H    56  // touch target: at least 48 px
#define PAGE_H   (SCR_H - HDR_H - TAB_H)
#define GUTTER   12
#define TILE_H   (PAGE_H - 2 * GUTTER)
#define TILE_PAD 12
#define TILE_BORDER 1
#define TILE_INNER_W(w) ((w) - 2 * TILE_PAD - 2 * TILE_BORDER)
#define TILE_INNER_H    (TILE_H - 2 * TILE_PAD - 2 * TILE_BORDER)
#define TILE_BODY_Y     38  // content starts below the f28 tile title

// Chips (ui_chip): f16 text with this padding.
#define CHIP_PAD_HOR 10
#define CHIP_PAD_VER 4
#define CHIP_H       (LH_F16 + 2 * CHIP_PAD_VER)
#define BADGE_W      97   // "NO DATA" f16 is 77 px + 2 * CHIP_PAD_HOR, the widest badge
#define KV_KEY_GAP   4    // space between a ui_kv key and its value
#define KV_KEY_DY    3    // lines up the f16 key baseline with the f20 value

// Header, left to right: title, DISPLAY ONLY chip, team name (centred), uptime or OTA chip in
// one slot, fault summary chip.
#define TOUCH_MIN      48
#define HDR_TITLE_W    164  // "SLOP CONTROLLER" f16
#define HDR_CHIP_X     (GUTTER + HDR_TITLE_W + GUTTER)
#define HDR_CHIP_W     144  // "DISPLAY ONLY" f16 + 2 * CHIP_PAD_HOR
#define HDR_TEAM_W     80   // "MINGA" f20
#define HDR_TEAM_X     ((SCR_W - HDR_TEAM_W) / 2)
#define HDR_LINK_PAD   6
#define HDR_LINK_W     148  // fault summary chip
#define HDR_UPTIME_W   112  // also the OTA chip
#define HDR_UPTIME_X   (SCR_W - GUTTER - HDR_LINK_W - GUTTER - HDR_UPTIME_W)

// Tab bar.
#define TAB_COUNT 4
#define TAB_W     (SCR_W / TAB_COUNT)

// ---- STATUS page: one tile per peer node from the system table, then the LOGIC tile.
#define ST_LOGIC_W  320
#define ST_NODE_W   ((SCR_W - ST_LOGIC_W - (UI_PEER_COUNT + 2) * GUTTER) / UI_PEER_COUNT)
#define ST_NODE_X(i) (GUTTER + (i) * (ST_NODE_W + GUTTER))
#define ST_LOGIC_X  (SCR_W - GUTTER - ST_LOGIC_W)

// Node tile: percent, permille, a level bar, the LIVE/STALE badge row, the age, the badge source.
#define NODE_INNER_W  TILE_INNER_W(ST_NODE_W)
#define NODE_PCT_Y    TILE_BODY_Y
#define NODE_PM_Y     (NODE_PCT_Y + LH_F48 + 4)
#define NODE_BAR_Y    (NODE_PM_Y + LH_F20 + 8)
#define NODE_BAR_H    20
#define NODE_BADGE_Y  (NODE_BAR_Y + NODE_BAR_H + 12)
#define NODE_AGE_KEY_W 35  // "AGE" f16
#define NODE_AGE_Y    (NODE_BADGE_Y + CHIP_H + 4)
#define NODE_SRC_Y    (TILE_INNER_H - LH_F16)

// Logic tile: mode, the output fields, PUMP_CMD against PUMP_STATE, the relay verdict.
#define LOGIC_INNER_W TILE_INNER_W(ST_LOGIC_W)
#define LG_MODE_KEY_Y TILE_BODY_Y
#define LG_MODE_Y     (LG_MODE_KEY_Y + LH_F16)
#define LG_OUT_KEY_Y  (LG_MODE_Y + LH_F48 + 6)
#define LG_ROW_Y      (LG_OUT_KEY_Y + LH_F16 + 4)
#define LG_ROW_DY     26
#define LG_KEY_W      170
#define LG_VAL_W      (LOGIC_INNER_W - LG_KEY_W)
#define LG_CMD_Y      (LG_ROW_Y + UI_OUT_MAX * LG_ROW_DY + 4)
#define LG_REL_Y      (LG_CMD_Y + LG_ROW_DY)
#define LG_VERDICT_Y  (LG_REL_Y + LG_ROW_DY + 4)

// ---- FAULTS page: one row per ui_faults entry, a note at the bottom.
#define FLT_W        (SCR_W - 2 * GUTTER)
#define FLT_INNER_W  TILE_INNER_W(FLT_W)
#define FLT_ROW_Y    TILE_BODY_Y
#define FLT_ROW_DY   36
#define FLT_LABEL_X  (BADGE_W + GUTTER)
#define FLT_LABEL_W  190  // "CISTERN LEVEL" f20
#define FLT_DETAIL_X (FLT_LABEL_X + FLT_LABEL_W + GUTTER)
#define FLT_DETAIL_W (FLT_INNER_W - FLT_DETAIL_X)
#define FLT_NOTE_LINES 2
#define FLT_NOTE_Y   (TILE_INNER_H - FLT_NOTE_LINES * LH_F16)

// ---- NETWORK page: SOURCES table (peers, then BENCH) and the BENCH LINK key/value list.
#define LINK_KEY_W   152  // "PUMP_CMD SENT" f16 is 147 px + KV_KEY_GAP
#define LINK_VAL_W   164  // the MAC "aa:bb:cc:dd:ee:ff" f20 is 163 px
#define LINK_W       (LINK_KEY_W + LINK_VAL_W + 2 * TILE_PAD + 2 * TILE_BORDER)
#define SRC_W        (SCR_W - 3 * GUTTER - LINK_W)
#define SRC_INNER_W  TILE_INNER_W(SRC_W)
#define SRC_HEAD_Y   TILE_BODY_Y
#define SRC_ROW_Y    (SRC_HEAD_Y + LH_F16 + 8)
#define SRC_ROW_DY   32
#define SRC_ROWS     (UI_PEER_COUNT + 1)
#define SRC_COLS     5
// Column x of RX, GAPS, DUP, SEQ and AGE, after the row names. Cells end in dots when too wide.
#define SRC_COL_GAP  2
#define SRC_COL_X    {92, 156, 220, 284, 322}
#define SRC_NOTE_Y   (SRC_ROW_Y + SRC_ROWS * SRC_ROW_DY + 6)
#define SRC_NOTE_LINES 7
#define LINK_ROW_Y   TILE_BODY_Y
#define LINK_ROW_DY  28
#define LINK_ROWS    10

// ---- ABOUT page: two tiles of key/value rows.
#define ABOUT_W      ((SCR_W - 3 * GUTTER) / 2)
#define ABOUT_KEY_W  140  // "INTERNAL FREE" f16 is 132 px
#define ABOUT_VAL_W  (TILE_INNER_W(ABOUT_W) - ABOUT_KEY_W)
#define ABOUT_ROW_Y  TILE_BODY_Y
#define ABOUT_ROW_DY 34
#define ABOUT_ROWS   6
#define ABOUT_NOTE_Y (ABOUT_ROW_Y + ABOUT_ROWS * ABOUT_ROW_DY + 8)
#define ABOUT_NOTE_LINES 4
