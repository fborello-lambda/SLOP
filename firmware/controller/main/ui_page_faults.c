// FAULTS page: what the controller can infer from what reaches it, one ui_faults row each.
#include "ui_pages.h"
#include "ui_text.h"
#include "ui_widgets.h"

static lv_obj_t *s_sev[UI_FAULT_ROWS], *s_label[UI_FAULT_ROWS], *s_detail[UI_FAULT_ROWS];

static void build(lv_obj_t *page, uint8_t self)
{
    (void)self;
    lv_obj_t *t = ui_tile(page, GUTTER, FLT_W, "FAULTS");
    for (int i = 0; i < UI_FAULT_ROWS; i++) {
        int32_t y = FLT_ROW_Y + i * FLT_ROW_DY;
        s_sev[i] = ui_badge(t, "");
        lv_obj_set_pos(s_sev[i], 0, y);
        s_label[i] = ui_text(t, &st_f20, FLT_LABEL_X, y, "");
        lv_obj_set_width(s_label[i], FLT_LABEL_W);
        s_detail[i] = ui_text(t, &st_f20, FLT_DETAIL_X, y, "");
        lv_obj_set_width(s_detail[i], FLT_DETAIL_W);
        lv_label_set_long_mode(s_detail[i], LV_LABEL_LONG_MODE_DOTS);
        lv_obj_set_style_text_color(s_detail[i], COL_TEXT_2, 0);
    }
    lv_obj_t *n = ui_text(t, &st_f16, 0, FLT_NOTE_Y, TXT_FAULT_NOTE);
    lv_obj_set_width(n, FLT_INNER_W);
    lv_label_set_long_mode(n, LV_LABEL_LONG_MODE_WRAP);
    lv_obj_set_style_text_color(n, COL_MUTED, 0);
}

static void update(const ui_model_t *m, const ui_fault_t *f, int64_t now)
{
    (void)m;
    (void)now;
    for (int i = 0; i < UI_FAULT_ROWS; i++) {
        bool fault = f[i].sev == UI_SEV_FAULT, warn = f[i].sev == UI_SEV_WARN;
        ui_set_chip(s_sev[i], ui_sev_name(f[i].sev), fault ? COL_FAULT : warn ? COL_WARN : COL_OK,
                    fault ? COL_FAULT_FILL : warn ? COL_WARN_FILL : COL_OK_FILL);
        ui_set_text(s_label[i], f[i].label);
        ui_set_text(s_detail[i], f[i].detail);
    }
}

const ui_page_t ui_page_faults = {"FAULTS", build, update};
