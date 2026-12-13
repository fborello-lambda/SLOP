// Palette, shared styles and helpers of the controller screen. See ui_widgets.h.

#include "ui_widgets.h"

#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#include "ui_logic.h"

lv_style_t st_tile, st_chip, st_tab, st_tab_pressed, st_tab_active, st_bar, st_bar_ind;
lv_style_t st_f16, st_f20, st_f28, st_f48;

void ui_styles_init(void)
{
    lv_style_init(&st_tile);
    lv_style_set_bg_color(&st_tile, COL_RAISED);
    lv_style_set_bg_opa(&st_tile, LV_OPA_COVER);
    lv_style_set_border_color(&st_tile, COL_LINE);
    lv_style_set_border_width(&st_tile, TILE_BORDER);
    lv_style_set_radius(&st_tile, 6);
    lv_style_set_pad_all(&st_tile, TILE_PAD);

    lv_style_init(&st_chip);
    lv_style_set_bg_opa(&st_chip, LV_OPA_COVER);
    lv_style_set_bg_color(&st_chip, COL_NEUTRAL);
    lv_style_set_radius(&st_chip, 3);
    lv_style_set_pad_hor(&st_chip, CHIP_PAD_HOR);
    lv_style_set_pad_ver(&st_chip, CHIP_PAD_VER);
    lv_style_set_text_font(&st_chip, &lv_font_montserrat_16);
    lv_style_set_text_color(&st_chip, COL_TEXT_2);

    lv_style_init(&st_tab);
    lv_style_set_bg_opa(&st_tab, LV_OPA_COVER);
    lv_style_set_bg_color(&st_tab, COL_CHROME);
    lv_style_set_border_color(&st_tab, COL_LINE);
    lv_style_set_border_width(&st_tab, 1);
    lv_style_set_border_side(&st_tab, LV_BORDER_SIDE_TOP | LV_BORDER_SIDE_RIGHT);
    lv_style_set_text_font(&st_tab, &lv_font_montserrat_20);
    lv_style_set_text_color(&st_tab, COL_TEXT_2);

    lv_style_init(&st_tab_pressed);
    lv_style_set_bg_color(&st_tab_pressed, COL_PRESSED);

    lv_style_init(&st_tab_active);
    lv_style_set_bg_color(&st_tab_active, COL_HEADER);
    lv_style_set_text_color(&st_tab_active, COL_TEXT);
    lv_style_set_border_color(&st_tab_active, COL_INFO);
    lv_style_set_border_width(&st_tab_active, 4);
    lv_style_set_border_side(&st_tab_active, LV_BORDER_SIDE_TOP);

    lv_style_init(&st_bar);
    lv_style_set_bg_opa(&st_bar, LV_OPA_COVER);
    lv_style_set_bg_color(&st_bar, COL_BG);
    lv_style_set_border_color(&st_bar, COL_LINE_HI);
    lv_style_set_border_width(&st_bar, 1);
    lv_style_set_radius(&st_bar, 3);
    lv_style_set_pad_all(&st_bar, 3);
    lv_style_set_anim_duration(&st_bar, 0);

    lv_style_init(&st_bar_ind);
    lv_style_set_bg_opa(&st_bar_ind, LV_OPA_COVER);
    lv_style_set_bg_color(&st_bar_ind, COL_WATER);
    lv_style_set_radius(&st_bar_ind, 2);

    const lv_font_t *fonts[] = {&lv_font_montserrat_16, &lv_font_montserrat_20,
                                &lv_font_montserrat_28, &lv_font_montserrat_48};
    lv_style_t *fs[] = {&st_f16, &st_f20, &st_f28, &st_f48};
    for (int i = 0; i < 4; i++) {
        lv_style_init(fs[i]);
        lv_style_set_text_font(fs[i], fonts[i]);
        lv_style_set_text_color(fs[i], i == 0 ? COL_TEXT_2 : COL_TEXT);
    }
}

lv_obj_t *ui_box(lv_obj_t *parent, int32_t x, int32_t y, int32_t w, int32_t h)
{
    lv_obj_t *o = lv_obj_create(parent);
    lv_obj_remove_style_all(o);
    lv_obj_set_scrollable(o, false);
    lv_obj_set_clickable(o, false);
    lv_obj_set_pos(o, x, y);
    lv_obj_set_size(o, w, h);
    return o;
}

lv_obj_t *ui_text(lv_obj_t *parent, lv_style_t *font, int32_t x, int32_t y, const char *s)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_obj_add_style(l, font, 0);
    lv_obj_set_pos(l, x, y);
    lv_label_set_text(l, s);
    return l;
}

lv_obj_t *ui_tile(lv_obj_t *parent, int32_t x, int32_t w, const char *title)
{
    lv_obj_t *t = ui_box(parent, x, GUTTER, w, TILE_H);
    lv_obj_add_style(t, &st_tile, 0);
    ui_text(t, &st_f28, 0, 0, title);
    return t;
}

lv_obj_t *ui_chip(lv_obj_t *parent, const char *s)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_obj_add_style(l, &st_chip, 0);
    lv_label_set_text(l, s);
    return l;
}

lv_obj_t *ui_badge(lv_obj_t *parent, const char *s)
{
    lv_obj_t *l = ui_chip(parent, s);
    lv_obj_set_width(l, BADGE_W);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
    return l;
}

lv_obj_t *ui_kv(lv_obj_t *parent, int32_t y, int32_t key_w, int32_t val_w, const char *key)
{
    lv_obj_t *k = ui_text(parent, &st_f16, 0, y + KV_KEY_DY, key);
    lv_obj_set_width(k, key_w - KV_KEY_GAP);
    lv_label_set_long_mode(k, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_t *v = ui_text(parent, &st_f20, key_w, y, "-");
    lv_obj_set_width(v, val_w);
    lv_label_set_long_mode(v, LV_LABEL_LONG_MODE_DOTS);
    return v;
}

void ui_set_text(lv_obj_t *l, const char *s)
{
    if (strcmp(lv_label_get_text(l), s) != 0) {
        lv_label_set_text(l, s);
    }
}

void ui_set_color(lv_obj_t *o, lv_color_t c)
{
    if (!lv_color_eq(lv_obj_get_style_text_color(o, 0), c)) {
        lv_obj_set_style_text_color(o, c, 0);
    }
}

void ui_set_bg(lv_obj_t *o, lv_color_t c)
{
    if (!lv_color_eq(lv_obj_get_style_bg_color(o, 0), c)) {
        lv_obj_set_style_bg_color(o, c, 0);
    }
}

void ui_set_border(lv_obj_t *o, lv_color_t c)
{
    if (!lv_color_eq(lv_obj_get_style_border_color(o, 0), c)) {
        lv_obj_set_style_border_color(o, c, 0);
    }
}

void ui_set_indicator(lv_obj_t *bar, lv_color_t c)
{
    if (!lv_color_eq(lv_obj_get_style_bg_color(bar, LV_PART_INDICATOR), c)) {
        lv_obj_set_style_bg_color(bar, c, LV_PART_INDICATOR);
    }
}

void ui_set_chip(lv_obj_t *c, const char *s, lv_color_t fg, lv_color_t bg)
{
    ui_set_text(c, s);
    ui_set_color(c, fg);
    ui_set_bg(c, bg);
}

void ui_set_u32(lv_obj_t *l, uint32_t v)
{
    char buf[12];
    snprintf(buf, sizeof(buf), "%" PRIu32, v);
    ui_set_text(l, buf);
}

void ui_set_kb(lv_obj_t *l, size_t bytes)
{
    char buf[16];
    snprintf(buf, sizeof(buf), "%u KB", (unsigned)(bytes / 1024));
    ui_set_text(l, buf);
}

void ui_set_dur(lv_obj_t *l, int64_t us)
{
    char buf[16];
    ui_fmt_dur(buf, sizeof(buf), us);
    ui_set_text(l, buf);
}
