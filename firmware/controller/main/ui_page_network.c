// NETWORK page: per-source counters (peers from the system table, then the bench) and link stats.
#include <ctype.h>
#include <stdio.h>

#include "ui_pages.h"
#include "ui_text.h"
#include "ui_widgets.h"

enum { NETCOL_RX, NETCOL_GAPS, NETCOL_DUP, NETCOL_SEQ, NETCOL_AGE, NETCOL_COUNT };
_Static_assert(SRC_COLS == NETCOL_COUNT, "ui_layout.h SOURCES table");

static uint8_t s_ids[SRC_ROWS];  // peers, then SLOP_ID_BENCH
static size_t s_rows;
static lv_obj_t *s_cell[SRC_ROWS][NETCOL_COUNT];
static lv_obj_t *s_link[LK_COUNT];

static void build(lv_obj_t *p, uint8_t self)
{
    static const char *const heads[NETCOL_COUNT] = TXT_SRC_HEADS;
    static const int32_t col_x[NETCOL_COUNT] = SRC_COL_X;
    static const char *const keys[LK_COUNT] = TXT_LINK_KEYS;

    s_rows = ui_peers(self, s_ids);
    s_ids[s_rows++] = SLOP_ID_BENCH;
    lv_obj_t *a = ui_tile(p, GUTTER, SRC_W, "SOURCES");
    ui_text(a, &st_f16, 0, SRC_HEAD_Y, "SOURCE");
    for (int c = 0; c < NETCOL_COUNT; c++) {
        ui_text(a, &st_f16, col_x[c], SRC_HEAD_Y, heads[c]);
    }
    for (size_t r = 0; r < s_rows; r++) {
        char name[UI_NAME_MAX];
        const char *n = s_ids[r] == SLOP_ID_BENCH ? TXT_SRC_BENCH : slop_id_name(s_ids[r]);
        size_t i = 0;
        for (; n[i] != '\0' && i + 1 < sizeof(name); i++) {
            name[i] = (char)toupper((unsigned char)n[i]);
        }
        name[i] = '\0';
        int32_t y = SRC_ROW_Y + (int32_t)r * SRC_ROW_DY;
        lv_obj_t *l = ui_text(a, &st_f20, 0, y, name);
        lv_obj_set_width(l, col_x[0] - SRC_COL_GAP);
        lv_label_set_long_mode(l, LV_LABEL_LONG_MODE_DOTS);
        for (int c = 0; c < NETCOL_COUNT; c++) {
            int32_t end = c + 1 < NETCOL_COUNT ? col_x[c + 1] : SRC_INNER_W;
            s_cell[r][c] = ui_text(a, &st_f20, col_x[c], y, "-");
            lv_obj_set_width(s_cell[r][c], end - col_x[c] - SRC_COL_GAP);
            lv_label_set_long_mode(s_cell[r][c], LV_LABEL_LONG_MODE_DOTS);
        }
    }
    lv_obj_t *n = ui_text(a, &st_f16, 0, SRC_NOTE_Y, TXT_SRC_NOTE);
    lv_obj_set_width(n, SRC_INNER_W);
    lv_label_set_long_mode(n, LV_LABEL_LONG_MODE_WRAP);
    lv_obj_set_style_text_color(n, COL_MUTED, 0);

    lv_obj_t *b = ui_tile(p, 2 * GUTTER + SRC_W, LINK_W, "BENCH LINK");
    for (int k = 0; k < LK_COUNT; k++) {
        s_link[k] = ui_kv(b, LINK_ROW_Y + k * LINK_ROW_DY, LINK_KEY_W, LINK_VAL_W, keys[k]);
    }
}

static void update(const ui_model_t *m, const ui_fault_t *f, int64_t now)
{
    (void)f;
    const view_t *v = &m->v;
    const ui_radio_t *r = &v->radio;
    char buf[24];
    for (size_t i = 0; i < s_rows; i++) {
        uint8_t id = s_ids[i];
        bool bench = id == SLOP_ID_BENCH;
        const slop_seq_t *t = &v->seq[id];
        const ui_sample_t *last = bench ? &m->pump_state : &m->level[id];
        ui_set_u32(s_cell[i][NETCOL_RX], t->rx);
        // The bench seq also counts SIM and HELLO frames, so its gaps say nothing.
        if (!bench) {
            ui_set_u32(s_cell[i][NETCOL_GAPS], t->gaps);
            ui_set_u32(s_cell[i][NETCOL_DUP], t->dup);
        }
        if (t->have) {
            ui_set_u32(s_cell[i][NETCOL_SEQ], t->last);
        }
        if (last->at_us != 0) {
            ui_set_dur(s_cell[i][NETCOL_AGE], now - last->at_us);
            ui_set_color(s_cell[i][NETCOL_AGE], ui_fresh(now, last) ? COL_TEXT : COL_WARN);
        }
    }

    ui_set_text(s_link[LK_STATE], r->bench ? "LINKED" : "NO BENCH");
    ui_set_color(s_link[LK_STATE], r->bench ? COL_OK : COL_WARN);
    if (r->bench_mac_known) {
        const uint8_t *a = r->bench_mac;
        snprintf(buf, sizeof(buf), "%02x:%02x:%02x:%02x:%02x:%02x", a[0], a[1], a[2], a[3], a[4],
                 a[5]);
        ui_set_text(s_link[LK_MAC], buf);
    } else {
        ui_set_text(s_link[LK_MAC], "unknown");
    }
    // slop_node keeps the RSSI of the last bench frame after the bench is lost: show it only
    // while the bench is linked.
    if (r->bench && r->rssi != 0) {
        snprintf(buf, sizeof(buf), "%d dBm", r->rssi);
        ui_set_text(s_link[LK_RSSI], buf);
    } else {
        ui_set_text(s_link[LK_RSSI], "-");
    }
    ui_set_u32(s_link[LK_TXOK], r->tx_ok);
    ui_set_u32(s_link[LK_TXFAIL], r->tx_fail);
    ui_set_color(s_link[LK_TXFAIL], r->tx_fail ? COL_FAULT : COL_TEXT);
    ui_set_u32(s_link[LK_FOREIGN], r->rx_foreign);
    ui_set_u32(s_link[LK_LEARNED], r->bench_learned);
    ui_set_u32(s_link[LK_HELLO], r->hello_rx);
    ui_set_u32(s_link[LK_MISSED], r->hello_missed);
    ui_set_u32(s_link[LK_SENT], v->pump_cmd_n);
}

const ui_page_t ui_page_network = {"NETWORK", build, update};
