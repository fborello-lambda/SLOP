// Palette, shared styles and small LVGL helpers; call them on the LVGL task only.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include "lvgl.h"

// Dark steel palette, flat fills, 1 px hairlines, no animation. Green means ON or LIVE,
// mustard STALE or WARN, red a fault.
#define COL_BG         lv_color_hex(0x0B0F14)
#define COL_CHROME     lv_color_hex(0x131A22)
#define COL_RAISED     lv_color_hex(0x1A232D)
#define COL_HEADER     lv_color_hex(0x222E3A)
#define COL_LINE       lv_color_hex(0x2C3A48)
// A pressed tab takes the hairline colour on purpose: it is the next step up the steel ramp
// from COL_HEADER, so the press reads as one shade lighter without a new colour.
#define COL_PRESSED    COL_LINE
#define COL_LINE_HI    lv_color_hex(0x3E5063)
#define COL_TEXT       lv_color_hex(0xE6EDF3)
#define COL_TEXT_2     lv_color_hex(0xA8B6C4)
#define COL_MUTED      lv_color_hex(0x6E7F90)
#define COL_STALE      lv_color_hex(0x8494A5)
#define COL_OK         lv_color_hex(0x2FBF71)
#define COL_OK_FILL    lv_color_hex(0x10281B)
#define COL_WARN       lv_color_hex(0xE8A33D)
#define COL_WARN_FILL  lv_color_hex(0x2E2312)
#define COL_FAULT      lv_color_hex(0xE5484D)
#define COL_FAULT_FILL lv_color_hex(0x2E1517)
#define COL_INFO       lv_color_hex(0x4C9AFF)
#define COL_NEUTRAL    lv_color_hex(0x1E2833)
#define COL_WATER      lv_color_hex(0x2F86D6)

// Screen geometry: see ui_layout.h.
#include "ui_layout.h"

// Shared styles. One static style per look, instead of local styles on each object, saves
// PSRAM and the CPU time LVGL spends resolving styles.
extern lv_style_t st_tile, st_chip, st_tab, st_tab_pressed, st_tab_active, st_bar, st_bar_ind;
extern lv_style_t st_f16, st_f20, st_f28, st_f48;

void ui_styles_init(void);

// A plain container: no theme style, no scroll, no touch.
lv_obj_t *ui_box(lv_obj_t *parent, int32_t x, int32_t y, int32_t w, int32_t h);
// A label in one of the st_f* font styles.
lv_obj_t *ui_text(lv_obj_t *parent, lv_style_t *font, int32_t x, int32_t y, const char *s);
// A full-height tile at x in the page, with a title.
lv_obj_t *ui_tile(lv_obj_t *parent, int32_t x, int32_t w, const char *title);
// A small filled label (badge).
lv_obj_t *ui_chip(lv_obj_t *parent, const char *s);
// A chip of fixed width BADGE_W with centred text: LIVE, STALE or NO DATA.
lv_obj_t *ui_badge(lv_obj_t *parent, const char *s);
// One key/value row at y. Returns the value label.
lv_obj_t *ui_kv(lv_obj_t *parent, int32_t y, int32_t key_w, int32_t val_w, const char *key);

// Setters that skip no-ops, so a refresh that changes nothing does not invalidate the screen.
void ui_set_text(lv_obj_t *l, const char *s);
void ui_set_color(lv_obj_t *o, lv_color_t c);
void ui_set_bg(lv_obj_t *o, lv_color_t c);
void ui_set_border(lv_obj_t *o, lv_color_t c);
// Background colour of the LV_PART_INDICATOR of a bar.
void ui_set_indicator(lv_obj_t *bar, lv_color_t c);
void ui_set_chip(lv_obj_t *c, const char *s, lv_color_t fg, lv_color_t bg);
void ui_set_u32(lv_obj_t *l, uint32_t v);
void ui_set_kb(lv_obj_t *l, size_t bytes);
// "1.2 s" style duration (see ui_fmt_dur).
void ui_set_dur(lv_obj_t *l, int64_t us);
