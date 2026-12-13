// Host test of main/ui_layout.h: every box inside its parent, no overlaps, fixed texts fit.
//
// A text box is its line height times its line count, and the width the page gives it. Widths of
// the fixed strings in main/ui_text.h come from the LVGL font tables in font_widths.h (advance
// widths without kerning; kerning only makes Montserrat narrower). No LVGL here.

#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "font_widths.h"
#include "ui_layout.h"
#include "ui_text.h"

typedef struct {
    const char *name;
    int x, y, w, h;
} rect_t;

static int s_checked;

static void inside(rect_t r, int w, int h)
{
    s_checked++;
    if (r.x < 0 || r.y < 0 || r.w <= 0 || r.h <= 0 || r.x + r.w > w || r.y + r.h > h) {
        fprintf(stderr, "FAIL %s: (%d,%d %dx%d) is outside %dx%d\n", r.name, r.x, r.y, r.w, r.h,
                w, h);
        assert(0);
    }
}

static void apart(rect_t a, rect_t b)
{
    s_checked++;
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
        fprintf(stderr, "FAIL %s overlaps %s\n", a.name, b.name);
        assert(0);
    }
}

static const unsigned short *font(int px)
{
    assert(px == 16 || px == 20 || px == 28 || px == 48);
    return px == 16 ? font_w_16 : px == 20 ? font_w_20 : px == 28 ? font_w_28 : font_w_48;
}

// Width in px of s[0..n) in Montserrat px.
static int span_w(int px, const char *s, size_t n)
{
    const unsigned short *t = font(px);
    int sum = 0;
    for (size_t i = 0; i < n; i++) {
        assert(s[i] >= FONT_W_FIRST && s[i] <= FONT_W_LAST);
        sum += t[s[i] - FONT_W_FIRST];
    }
    return (sum + 15) / 16;
}

static int text_w(int px, const char *s)
{
    return span_w(px, s, strlen(s));
}

static void fits(const char *what, int px, const char *s, int max)
{
    s_checked++;
    int w = text_w(px, s);
    if (w > max) {
        fprintf(stderr, "FAIL %s: \"%s\" f%d is %d px, more than %d\n", what, s, px, w, max);
        assert(0);
    }
}

// Lines of s when LVGL wraps it at spaces into max px (greedy, as LV_LABEL_LONG_MODE_WRAP).
static int wrap_lines(int px, const char *s, int max)
{
    int lines = 1;
    const char *line = s;
    while (*line) {
        const char *end = line, *p = line;
        while (*p) {
            const char *w = p;
            while (*w && *w != ' ') {
                w++;
            }
            if (span_w(px, line, (size_t)(w - line)) > max && end != line) {
                break;
            }
            end = w;
            p = *w ? w + 1 : w;
        }
        if (!*end) {
            break;
        }
        line = end + 1;
        lines++;
    }
    return lines;
}

static void fits_wrapped(const char *what, int px, const char *s, int max, int lines)
{
    s_checked++;
    int n = wrap_lines(px, s, max);
    if (n > lines) {
        fprintf(stderr, "FAIL %s: wraps to %d lines in %d px, room for %d\n", what, n, max, lines);
        assert(0);
    }
}

// Header: every item inside the strip, none overlapping, MINGA centred.
static void test_header(void)
{
    char ota[16];
    snprintf(ota, sizeof(ota), TXT_OTA_FMT, 100);
    assert(strcmp(ota, TXT_OTA_MAX) == 0);
    rect_t title = {"title", GUTTER, (HDR_H - LH_F16) / 2, HDR_TITLE_W, LH_F16};
    rect_t chip = {"display-only chip", HDR_CHIP_X, (HDR_H - CHIP_H) / 2, HDR_CHIP_W, CHIP_H};
    rect_t team = {"team", HDR_TEAM_X, (HDR_H - LH_F20) / 2, HDR_TEAM_W, LH_F20};
    rect_t up = {"uptime/OTA", HDR_UPTIME_X, (HDR_H - CHIP_H) / 2, HDR_UPTIME_W, CHIP_H};
    rect_t faults = {"fault chip", SCR_W - GUTTER - HDR_LINK_W, (HDR_H - CHIP_H) / 2 - HDR_LINK_PAD,
                     HDR_LINK_W, CHIP_H + 2 * HDR_LINK_PAD};
    rect_t all[] = {title, chip, team, up, faults};
    for (size_t i = 0; i < sizeof(all) / sizeof(all[0]); i++) {
        inside(all[i], SCR_W, HDR_H);
        for (size_t j = i + 1; j < sizeof(all) / sizeof(all[0]); j++) {
            apart(all[i], all[j]);
        }
    }
    // The team name sits in the middle of the panel, with a gutter of air on both sides.
    s_checked++;
    assert(strcmp(TXT_HDR_TEAM, "MINGA") == 0);
    assert(2 * HDR_TEAM_X + HDR_TEAM_W == SCR_W || 2 * HDR_TEAM_X + HDR_TEAM_W == SCR_W - 1);
    s_checked++;
    assert(HDR_TEAM_X - (HDR_CHIP_X + HDR_CHIP_W) >= GUTTER);
    assert(HDR_UPTIME_X - (HDR_TEAM_X + HDR_TEAM_W) >= GUTTER);
    fits("header title", 16, TXT_HDR_TITLE, HDR_TITLE_W);
    fits("header chip", 16, TXT_HDR_CHIP, HDR_CHIP_W - 2 * CHIP_PAD_HOR);
    fits("team name", 20, TXT_HDR_TEAM, HDR_TEAM_W);
    fits("uptime", 16, TXT_UPTIME_MAX, HDR_UPTIME_W);
    fits("uptime", 16, "up 599 min", HDR_UPTIME_W);  // the widest minute form of ui_fmt_dur
    fits("uptime", 16, "up 59.9 s", HDR_UPTIME_W);
    fits("OTA chip", 16, TXT_OTA_MAX, HDR_UPTIME_W - 2 * CHIP_PAD_HOR);
    fits("fault summary", 16, TXT_FAULTS_MAX, HDR_LINK_W - 2 * CHIP_PAD_HOR);
}

static void test_frame(void)
{
    inside((rect_t){"page", 0, HDR_H, SCR_W, PAGE_H}, SCR_W, SCR_H);
    inside((rect_t){"tab bar", 0, HDR_H + PAGE_H, SCR_W, TAB_H}, SCR_W, SCR_H);
    s_checked++;
    assert(TAB_H >= TOUCH_MIN && TAB_W >= TOUCH_MIN);
    inside((rect_t){"tile", GUTTER, GUTTER, SCR_W - 2 * GUTTER, TILE_H}, SCR_W, PAGE_H);
    fits("badge", 16, "NO DATA", BADGE_W - 2 * CHIP_PAD_HOR);
}

static void test_status(void)
{
    int iw = NODE_INNER_W, ih = TILE_INNER_H;
    for (int i = 0; i < UI_PEER_COUNT; i++) {
        inside((rect_t){"node tile", ST_NODE_X(i), GUTTER, ST_NODE_W, TILE_H}, SCR_W, PAGE_H);
    }
    rect_t logic = {"logic tile", ST_LOGIC_X, GUTTER, ST_LOGIC_W, TILE_H};
    inside(logic, SCR_W, PAGE_H);
    apart((rect_t){"last node tile", ST_NODE_X(UI_PEER_COUNT - 1), GUTTER, ST_NODE_W, TILE_H},
          logic);
    rect_t node[] = {
        {"pct", 0, NODE_PCT_Y, iw, LH_F48},
        {"permille", 0, NODE_PM_Y, iw, LH_F20},
        {"bar", 0, NODE_BAR_Y, iw, NODE_BAR_H},
        {"badge", 0, NODE_BADGE_Y, BADGE_W, CHIP_H},
        {"age", 0, NODE_AGE_Y, iw, LH_F20},
        {"badge source", 0, NODE_SRC_Y, iw, LH_F16},
    };
    for (size_t i = 0; i < sizeof(node) / sizeof(node[0]); i++) {
        inside(node[i], iw, ih);
        if (i > 0) {
            apart(node[i - 1], node[i]);
        }
    }
    fits("level pct", 48, "100.0%", iw);
    fits("permille", 20, "1000 / 1000", iw);
    fits("age key", 16, TXT_AGE_KEY, NODE_AGE_KEY_W);
    fits("age", 20, "599 s", iw - NODE_AGE_KEY_W - KV_KEY_GAP);
    // Every peer name from the system table must fit its tile title and the badge source.
    uint8_t ids[UI_PEER_COUNT];
    size_t n = ui_peers(SLOP_ID_CONTROLLER, ids);
    for (size_t i = 0; i < n; i++) {
        char t[UI_NAME_MAX], src[64];
        const char *s = slop_id_name(ids[i]);
        size_t k = 0;
        for (; s[k] && k + 1 < sizeof(t); k++) {
            t[k] = (char)(s[k] >= 'a' && s[k] <= 'z' ? s[k] - 32 : s[k]);
        }
        t[k] = '\0';
        fits("node tile title", 28, t, iw);
        snprintf(src, sizeof(src), TXT_BADGE_FROM "_fresh", s);
        fits("badge source", 16, src, iw);
    }

    int lw = LOGIC_INNER_W;
    rect_t lg[] = {
        {"mode key", 0, LG_MODE_KEY_Y, lw, LH_F16},
        {"mode", 0, LG_MODE_Y, lw, LH_F48},
        {"outputs key", 0, LG_OUT_KEY_Y, lw, LH_F16},
        {"output rows", 0, LG_ROW_Y, lw, UI_OUT_MAX * LG_ROW_DY},
        {"cmd", 0, LG_CMD_Y, lw, LH_F20},
        {"relay", 0, LG_REL_Y, lw, LH_F20},
        {"verdict", 0, LG_VERDICT_Y, lw, CHIP_H},
    };
    for (size_t i = 0; i < sizeof(lg) / sizeof(lg[0]); i++) {
        inside(lg[i], lw, ih);
        if (i > 0) {
            apart(lg[i - 1], lg[i]);
        }
    }
    s_checked++;
    assert(LG_ROW_DY >= LH_F20);
    fits("mode key", 16, "MODE (state 255)", lw);
    fits("mode", 48, "OFF", lw);
    for (int i = 0; i < UI_OUT_COUNT; i++) {
        fits("output name", 16, ui_out_name(i), LG_KEY_W - KV_KEY_GAP);
        fits("output value", 20, "false", LG_VAL_W);
    }
    for (int i = 0; i < UI_MODE_COUNT; i++) {
        fits("mode name", 48, ui_mode_name((uint8_t)i), lw);
    }
    fits("cmd key", 16, TXT_CMD_KEY, LG_KEY_W - KV_KEY_GAP);
    fits("relay key", 16, TXT_REL_KEY, LG_KEY_W - KV_KEY_GAP);
    for (int v = UI_PUMP_NO_DATA; v <= UI_PUMP_FOLLOWS; v++) {
        fits("verdict", 16, ui_pump_verdict_text((ui_pump_verdict_t)v), lw - 2 * CHIP_PAD_HOR);
    }
}

static void test_faults(void)
{
    inside((rect_t){"faults tile", GUTTER, GUTTER, FLT_W, TILE_H}, SCR_W, PAGE_H);
    rect_t rows = {"fault rows", 0, FLT_ROW_Y, FLT_INNER_W, UI_FAULT_ROWS * FLT_ROW_DY};
    rect_t note = {"fault note", 0, FLT_NOTE_Y, FLT_INNER_W, FLT_NOTE_LINES * LH_F16};
    inside(rows, FLT_INNER_W, TILE_INNER_H);
    inside(note, FLT_INNER_W, TILE_INNER_H);
    apart(rows, note);
    s_checked++;
    assert(FLT_ROW_DY >= CHIP_H && FLT_ROW_DY >= LH_F20 && FLT_DETAIL_W > 0);
    fits_wrapped("fault note", 16, TXT_FAULT_NOTE, FLT_INNER_W, FLT_NOTE_LINES);
    fits("fault label", 20, "CISTERN LEVEL", FLT_LABEL_W);
    fits("fault label", 20, "BENCH LINK", FLT_LABEL_W);
    fits("severity", 16, "FAULT", BADGE_W - 2 * CHIP_PAD_HOR);
}

static void test_network(void)
{
    static const int col[SRC_COLS] = SRC_COL_X;
    static const char *const heads[SRC_COLS] = TXT_SRC_HEADS;
    static const char *const keys[LK_COUNT] = TXT_LINK_KEYS;
    rect_t src = {"sources tile", GUTTER, GUTTER, SRC_W, TILE_H};
    rect_t link = {"link tile", 2 * GUTTER + SRC_W, GUTTER, LINK_W, TILE_H};
    inside(src, SCR_W, PAGE_H);
    inside(link, SCR_W, PAGE_H);
    apart(src, link);
    for (int c = 0; c < SRC_COLS; c++) {
        int end = c + 1 < SRC_COLS ? col[c + 1] : SRC_INNER_W;
        inside((rect_t){"column", col[c], SRC_HEAD_Y, end - col[c] - SRC_COL_GAP, LH_F16},
               SRC_INNER_W, TILE_INNER_H);
        fits("column head", 16, heads[c], end - col[c] - SRC_COL_GAP);
    }
    fits("source name", 20, "CISTERN", col[0] - SRC_COL_GAP);
    fits("source name", 20, TXT_SRC_BENCH, col[0] - SRC_COL_GAP);
    rect_t rows = {"source rows", 0, SRC_ROW_Y, SRC_INNER_W, SRC_ROWS * SRC_ROW_DY};
    rect_t note = {"source note", 0, SRC_NOTE_Y, SRC_INNER_W, SRC_NOTE_LINES * LH_F16};
    inside(rows, SRC_INNER_W, TILE_INNER_H);
    inside(note, SRC_INNER_W, TILE_INNER_H);
    apart(rows, note);
    fits_wrapped("source note", 16, TXT_SRC_NOTE, SRC_INNER_W, SRC_NOTE_LINES);
    s_checked++;
    assert(LINK_ROWS == LK_COUNT && LINK_ROW_DY >= LH_F20);
    inside((rect_t){"link rows", 0, LINK_ROW_Y, LINK_KEY_W + LINK_VAL_W, LINK_ROWS * LINK_ROW_DY},
           TILE_INNER_W(LINK_W), TILE_INNER_H);
    for (int k = 0; k < LK_COUNT; k++) {
        fits("link key", 16, keys[k], LINK_KEY_W - KV_KEY_GAP);
    }
    fits("bench mac", 20, "aa:bb:cc:dd:ee:ff", LINK_VAL_W);
}

static void test_about(void)
{
    static const char *const fw[AF_COUNT] = TXT_FW_KEYS;
    static const char *const board[AB_COUNT] = TXT_BOARD_KEYS;
    rect_t a = {"firmware tile", GUTTER, GUTTER, ABOUT_W, TILE_H};
    rect_t b = {"board tile", 2 * GUTTER + ABOUT_W, GUTTER, ABOUT_W, TILE_H};
    inside(a, SCR_W, PAGE_H);
    inside(b, SCR_W, PAGE_H);
    apart(a, b);
    s_checked++;
    assert(ABOUT_ROWS >= AF_COUNT && ABOUT_ROWS >= AB_COUNT);
    int iw = TILE_INNER_W(ABOUT_W);
    rect_t rows = {"about rows", 0, ABOUT_ROW_Y, iw, ABOUT_ROWS * ABOUT_ROW_DY};
    rect_t note = {"about note", 0, ABOUT_NOTE_Y, iw, ABOUT_NOTE_LINES * LH_F16};
    inside(rows, iw, TILE_INNER_H);
    inside(note, iw, TILE_INNER_H);
    apart(rows, note);
    fits_wrapped("about note", 16, TXT_ABOUT_NOTE, iw, ABOUT_NOTE_LINES);
    for (int i = 0; i < AF_COUNT; i++) {
        fits("firmware key", 16, fw[i], ABOUT_KEY_W - KV_KEY_GAP);
    }
    for (int i = 0; i < AB_COUNT; i++) {
        fits("board key", 16, board[i], ABOUT_KEY_W - KV_KEY_GAP);
    }
    fits("chip id", 20, "aa:bb:cc:dd:ee:ff", ABOUT_VAL_W);
}

int main(void)
{
    test_frame();
    test_header();
    test_status();
    test_faults();
    test_network();
    test_about();
    printf("test_ui_layout: %d checks passed\n", s_checked);
    return 0;
}
