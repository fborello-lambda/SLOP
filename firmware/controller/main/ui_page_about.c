// ABOUT page: firmware and board facts, uptime and heap.
#include "esp_heap_caps.h"
#include "ui_pages.h"
#include "ui_text.h"
#include "ui_widgets.h"

static lv_obj_t *s_fw[AF_COUNT], *s_board[AB_COUNT];

// Fixed facts: ui.c calls this once before build, on the task that builds the screen.
static ui_about_t s_about;

void ui_page_about_set(const ui_about_t *a)
{
    s_about = *a;
}

static void build(lv_obj_t *p, uint8_t self)
{
    (void)self;
    static const char *const fw[AF_COUNT] = TXT_FW_KEYS;
    static const char *const board[AB_COUNT] = TXT_BOARD_KEYS;
    lv_obj_t *a = ui_tile(p, GUTTER, ABOUT_W, "FIRMWARE");
    for (int i = 0; i < AF_COUNT; i++) {
        s_fw[i] = ui_kv(a, ABOUT_ROW_Y + i * ABOUT_ROW_DY, ABOUT_KEY_W, ABOUT_VAL_W, fw[i]);
    }
    lv_obj_t *n = ui_text(a, &st_f16, 0, ABOUT_NOTE_Y, TXT_ABOUT_NOTE);
    lv_obj_set_width(n, TILE_INNER_W(ABOUT_W));
    lv_label_set_long_mode(n, LV_LABEL_LONG_MODE_WRAP);
    lv_obj_set_style_text_color(n, COL_MUTED, 0);

    lv_obj_t *b = ui_tile(p, 2 * GUTTER + ABOUT_W, ABOUT_W, "BOARD");
    for (int i = 0; i < AB_COUNT; i++) {
        s_board[i] = ui_kv(b, ABOUT_ROW_Y + i * ABOUT_ROW_DY, ABOUT_KEY_W, ABOUT_VAL_W, board[i]);
    }
    ui_set_text(s_fw[AF_VERSION], s_about.version);
    ui_set_text(s_fw[AF_BUILT], s_about.built);
    ui_set_text(s_fw[AF_IDF], s_about.idf);
    ui_set_text(s_fw[AF_SLOT], s_about.slot);
    ui_set_u32(s_fw[AF_BOOTS], s_about.boot_count);
    ui_set_text(s_fw[AF_RESET], s_about.reset_reason);
    ui_set_text(s_board[AB_CHIPID], s_about.chip_id);
    ui_set_text(s_board[AB_CHIP], s_about.chip);
}

static void update(const ui_model_t *m, const ui_fault_t *f, int64_t now)
{
    (void)m;
    (void)f;
    ui_set_dur(s_board[AB_UP], now);
    ui_set_kb(s_board[AB_HEAP], heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    ui_set_kb(s_board[AB_HEAP_MIN], heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL));
    ui_set_kb(s_board[AB_PSRAM], heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

const ui_page_t ui_page_about = {"ABOUT", build, update};
