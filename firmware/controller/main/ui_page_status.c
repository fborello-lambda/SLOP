// STATUS page: one tile per peer node from the system table, and the logic's mode and outputs.
#include <ctype.h>
#include <stdio.h>

#include "ui_pages.h"
#include "ui_text.h"
#include "ui_widgets.h"

typedef struct {
    uint8_t id;
    lv_obj_t *pct, *permille, *bar, *badge, *age;
} node_tile_t;

static node_tile_t s_nodes[UI_PEER_COUNT];
static size_t s_n;
static lv_obj_t *s_mode_key, *s_mode, *s_out[UI_OUT_COUNT], *s_cmd, *s_rel, *s_verdict;

static void upper(char *dst, size_t n, const char *s)
{
    size_t i = 0;
    for (; s[i] != '\0' && i + 1 < n; i++) {
        dst[i] = (char)toupper((unsigned char)s[i]);
    }
    dst[i] = '\0';
}

static void build_node(lv_obj_t *page, node_tile_t *v, int i)
{
    char title[UI_NAME_MAX], src[48];
    upper(title, sizeof(title), slop_id_name(v->id));
    lv_obj_t *t = ui_tile(page, ST_NODE_X(i), ST_NODE_W, title);
    v->pct = ui_text(t, &st_f48, 0, NODE_PCT_Y, "--");
    lv_obj_set_style_text_color(v->pct, COL_MUTED, 0);
    v->permille = ui_text(t, &st_f20, 0, NODE_PM_Y, "");
    v->bar = lv_bar_create(t);
    lv_obj_remove_style_all(v->bar);
    lv_obj_add_style(v->bar, &st_bar, LV_PART_MAIN);
    lv_obj_add_style(v->bar, &st_bar_ind, LV_PART_INDICATOR);
    lv_obj_set_pos(v->bar, 0, NODE_BAR_Y);
    lv_obj_set_size(v->bar, NODE_INNER_W, NODE_BAR_H);
    lv_bar_set_range(v->bar, 0, 1000);
    lv_obj_set_clickable(v->bar, false);
    v->badge = ui_badge(t, "");
    lv_obj_set_pos(v->badge, 0, NODE_BADGE_Y);
    lv_obj_set_style_text_color(ui_text(t, &st_f16, 0, NODE_AGE_Y + KV_KEY_DY, TXT_AGE_KEY),
                                COL_MUTED, 0);
    v->age = ui_text(t, &st_f20, NODE_AGE_KEY_W + KV_KEY_GAP, NODE_AGE_Y, "-");
    // The badge shows the logic's own verdict; name the output it comes from.
    int f = ui_fresh_field(v->id);
    if (f >= 0) {
        snprintf(src, sizeof(src), TXT_BADGE_FROM, ui_out_name(f));
    } else {
        snprintf(src, sizeof(src), "%s", TXT_BADGE_NONE);
    }
    lv_obj_t *s = ui_text(t, &st_f16, 0, NODE_SRC_Y, src);
    lv_obj_set_width(s, NODE_INNER_W);
    lv_label_set_long_mode(s, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_color(s, COL_MUTED, 0);
}

static lv_obj_t *logic_row(lv_obj_t *t, int32_t y, const char *key)
{
    lv_obj_t *v = ui_kv(t, y, LG_KEY_W, LG_VAL_W, key);
    lv_obj_set_style_text_align(v, LV_TEXT_ALIGN_RIGHT, 0);
    return v;
}

static void build(lv_obj_t *page, uint8_t self)
{
    uint8_t ids[UI_PEER_COUNT];
    s_n = ui_peers(self, ids);
    for (size_t i = 0; i < s_n; i++) {
        s_nodes[i].id = ids[i];
        build_node(page, &s_nodes[i], (int)i);
    }
    lv_obj_t *t = ui_tile(page, ST_LOGIC_X, ST_LOGIC_W, "LOGIC");
    s_mode_key = ui_text(t, &st_f16, 0, LG_MODE_KEY_Y, "");
    lv_obj_set_style_text_color(s_mode_key, COL_MUTED, 0);
    s_mode = ui_text(t, &st_f48, 0, LG_MODE_Y, "--");
    lv_obj_set_style_text_color(ui_text(t, &st_f16, 0, LG_OUT_KEY_Y, TXT_OUT_KEY), COL_MUTED, 0);
    for (int i = 0; i < UI_OUT_COUNT; i++) {
        s_out[i] = logic_row(t, LG_ROW_Y + i * LG_ROW_DY, ui_out_name(i));
    }
    s_cmd = logic_row(t, LG_CMD_Y, TXT_CMD_KEY);
    s_rel = logic_row(t, LG_REL_Y, TXT_REL_KEY);
    s_verdict = ui_chip(t, "");
    lv_obj_set_width(s_verdict, LOGIC_INNER_W);
    lv_obj_set_style_text_align(s_verdict, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_set_pos(s_verdict, 0, LG_VERDICT_Y);
}

static void update_node(const ui_model_t *m, const node_tile_t *v, int64_t now)
{
    char buf[24];
    ui_reading_t r = ui_reading(&m->v, v->id);
    bool have = r != UI_READING_NO_DATA;
    bool live = r == UI_READING_LIVE;  // UNKNOWN (no <node>_fresh output) is shown neutral
    int32_t pm = m->v.level[v->id] > 1000 ? 1000 : m->v.level[v->id];  // the bar range
    if (have) {
        snprintf(buf, sizeof(buf), "%d.%d%%", (int)(pm / 10), (int)(pm % 10));
        ui_set_text(v->pct, buf);
        snprintf(buf, sizeof(buf), "%d / 1000", (int)pm);
        ui_set_text(v->permille, buf);
        ui_set_dur(v->age, now - m->level[v->id].at_us);
    }
    lv_color_t ink = r == UI_READING_STALE ? COL_STALE : COL_TEXT_2;
    ui_set_color(v->pct, !have ? COL_MUTED : live ? COL_TEXT : ink);
    ui_set_color(v->permille, live ? COL_TEXT_2 : ink);
    lv_bar_set_value(v->bar, have ? pm : 0, LV_ANIM_OFF);
    ui_set_indicator(v->bar, live ? COL_WATER : COL_LINE_HI);
    lv_color_t fg = r == UI_READING_LIVE ? COL_OK : r == UI_READING_STALE ? COL_WARN : COL_MUTED;
    lv_color_t bg = r == UI_READING_LIVE    ? COL_OK_FILL
                    : r == UI_READING_STALE ? COL_WARN_FILL
                                            : COL_NEUTRAL;
    ui_set_chip(v->badge, ui_reading_name(r), fg, bg);
}

static void on_off(lv_obj_t *l, bool have, bool on)
{
    ui_set_text(l, !have ? "-" : on ? "ON" : "OFF");
    ui_set_color(l, !have ? COL_MUTED : on ? COL_OK : COL_TEXT);
}

static void update(const ui_model_t *m, const ui_fault_t *f, int64_t now)
{
    (void)f;
    char buf[24];
    for (size_t i = 0; i < s_n; i++) {
        update_node(m, &s_nodes[i], now);
    }
    snprintf(buf, sizeof(buf), TXT_MODE_KEY, (unsigned)m->v.state_id);
    ui_set_text(s_mode_key, buf);
    if (m->v.steps > 0) {
        char mode[UI_NAME_MAX];
        upper(mode, sizeof(mode), ui_mode_name(m->v.state_id));
        ui_set_text(s_mode, mode);
    }
    for (int i = 0; i < UI_OUT_COUNT; i++) {
        ui_fmt_out(buf, sizeof(buf), i, m->v.out[i]);
        ui_set_text(s_out[i], m->v.steps > 0 ? buf : "-");
        bool on = ui_out_kind(i) == UI_OUT_BOOL && m->v.out[i];
        ui_set_color(s_out[i], on ? COL_OK : COL_TEXT);
    }
    on_off(s_cmd, m->pump_cmd.at_us != 0, m->v.pump_cmd);
    on_off(s_rel, m->pump_state.at_us != 0, m->v.pump_state);
    ui_pump_verdict_t pv = ui_pump_verdict(&m->pump_cmd, &m->pump_state, now);
    bool bad = pv == UI_PUMP_MISMATCH, ok = pv == UI_PUMP_FOLLOWS;
    ui_set_chip(s_verdict, ui_pump_verdict_text(pv), bad ? COL_FAULT : ok ? COL_OK : COL_WARN,
                bad ? COL_FAULT_FILL : ok ? COL_OK_FILL : COL_WARN_FILL);
}

const ui_page_t ui_page_status = {"STATUS", build, update};
