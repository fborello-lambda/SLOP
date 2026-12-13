// Controller screen: LVGL setup, header, tab bar and refresh; the pages live in ui_page_*.c.
#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "esp_app_desc.h"
#include "esp_chip_info.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lvgl.h"
#include "slop_boot.h"
#include "ui_pages.h"
#include "ui_text.h"
#include "ui_widgets.h"

static const char *TAG = "ui";

#define DRAW_LINES   48
#define VIEW_MS      250   // how often the screen picks up the last view
#define TASK_STACK   (8 * 1024)
#define TASK_PRIO    2
#define TASK_CORE    1     // Wi-Fi runs on core 0

// To add a page: write ui_page_<name>.c with build and update, and add it here.
static const ui_page_t *const s_page_defs[] = {&ui_page_status, &ui_page_faults,
                                               &ui_page_network, &ui_page_about};
#define PAGE_COUNT ((int)(sizeof(s_page_defs) / sizeof(s_page_defs[0])))
_Static_assert(PAGE_COUNT == TAB_COUNT, "ui_layout.h TAB_COUNT must match the page table");

static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static ui_model_t s_model;  // written by ui_update on the glue task, read by the LVGL task
static bool s_up;
static esp_lcd_panel_handle_t s_panel;
static esp_lcd_touch_handle_t s_touch;

static lv_obj_t *s_faults, *s_uptime, *s_ota;
static lv_obj_t *s_pages[PAGE_COUNT];
static lv_obj_t *s_tabs[PAGE_COUNT];
static int s_visible;
static ui_sev_t s_worst = UI_SEV_OK;
static ui_model_t s_snap;  // LVGL task copy, static to keep it off the task stack

static uint32_t tick_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

// The RGB driver copies the area into its PSRAM frame buffer before it returns.
static void flush(lv_display_t *disp, const lv_area_t *a, uint8_t *px)
{
    esp_lcd_panel_draw_bitmap(s_panel, a->x1, a->y1, a->x2 + 1, a->y2 + 1, px);
    lv_display_flush_ready(disp);
}

static void touch_read(lv_indev_t *indev, lv_indev_data_t *data)
{
    LV_UNUSED(indev);
    esp_lcd_touch_point_data_t p;
    uint8_t n = 0;
    esp_lcd_touch_read_data(s_touch);
    esp_lcd_touch_get_data(s_touch, &p, &n, 1);
    data->state = n > 0 ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
    if (n > 0) {
        data->point.x = p.x;
        data->point.y = p.y;
    }
}

static const ui_model_t *snapshot(void)
{
    portENTER_CRITICAL(&s_lock);
    s_snap = s_model;
    portEXIT_CRITICAL(&s_lock);
    return &s_snap;
}

static void set_hidden(lv_obj_t *o, bool hidden)
{
    if (lv_obj_is_hidden(o) != hidden) {  // a no-op set would still invalidate the area
        lv_obj_set_hidden(o, hidden);
    }
}

static lv_obj_t *header_chip(lv_obj_t *h, int32_t w)
{
    lv_obj_t *c = ui_chip(h, "");
    lv_obj_set_width(c, w);
    lv_obj_set_style_text_align(c, LV_TEXT_ALIGN_CENTER, 0);
    return c;
}

static void header(lv_obj_t *scr)
{
    lv_obj_t *h = ui_box(scr, 0, 0, SCR_W, HDR_H);
    lv_obj_set_style_bg_color(h, COL_CHROME, 0);
    lv_obj_set_style_bg_opa(h, LV_OPA_COVER, 0);
    lv_obj_set_style_border_color(h, COL_LINE, 0);
    lv_obj_set_style_border_width(h, TILE_BORDER, 0);
    lv_obj_set_style_border_side(h, LV_BORDER_SIDE_BOTTOM, 0);

    lv_obj_t *t = ui_text(h, &st_f16, 0, 0, TXT_HDR_TITLE);
    lv_obj_set_style_text_color(t, COL_TEXT, 0);
    lv_obj_set_width(t, HDR_TITLE_W);
    lv_obj_align(t, LV_ALIGN_LEFT_MID, GUTTER, 0);
    lv_obj_t *c = header_chip(h, HDR_CHIP_W);
    lv_label_set_text(c, TXT_HDR_CHIP);
    lv_obj_align(c, LV_ALIGN_LEFT_MID, HDR_CHIP_X, 0);

    lv_obj_t *team = ui_text(h, &st_f20, 0, 0, TXT_HDR_TEAM);
    lv_obj_set_width(team, HDR_TEAM_W);
    lv_obj_set_style_text_align(team, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_align(team, LV_ALIGN_LEFT_MID, HDR_TEAM_X, 0);

    // The uptime ticks on every refresh: the heartbeat that shows the screen is live. While an
    // OTA runs, the OTA chip takes its slot.
    s_uptime = ui_text(h, &st_f16, 0, 0, "up 0.0 s");
    lv_obj_set_width(s_uptime, HDR_UPTIME_W);
    lv_label_set_long_mode(s_uptime, LV_LABEL_LONG_MODE_CLIP);
    lv_obj_set_style_text_align(s_uptime, LV_TEXT_ALIGN_RIGHT, 0);
    lv_obj_align(s_uptime, LV_ALIGN_LEFT_MID, HDR_UPTIME_X, 0);
    s_ota = header_chip(h, HDR_UPTIME_W);
    lv_obj_align(s_ota, LV_ALIGN_LEFT_MID, HDR_UPTIME_X, 0);
    lv_obj_set_hidden(s_ota, true);

    s_faults = header_chip(h, HDR_LINK_W);
    lv_obj_set_style_pad_ver(s_faults, HDR_LINK_PAD, 0);
    lv_obj_align(s_faults, LV_ALIGN_RIGHT_MID, -GUTTER, 0);
}

static void update_header(const ui_model_t *m, const ui_fault_t *f, int64_t now)
{
    char buf[24], d[16];
    ui_sev_t worst;
    ui_fault_summary(f, UI_FAULT_ROWS, buf, sizeof(buf), &worst);
    bool fault = worst == UI_SEV_FAULT, warn = worst == UI_SEV_WARN;
    ui_set_chip(s_faults, buf, fault ? COL_FAULT : warn ? COL_WARN : COL_OK,
                fault ? COL_FAULT_FILL : warn ? COL_WARN_FILL : COL_OK_FILL);
    if (worst != s_worst) {
        ESP_LOGI(TAG, "faults: %s", buf);  // logging only: it decides nothing
        s_worst = worst;
    }

    bool ota = m->v.ota_pct != UI_OTA_IDLE;
    set_hidden(s_ota, !ota);
    set_hidden(s_uptime, ota);
    if (ota) {
        snprintf(buf, sizeof(buf), TXT_OTA_FMT, m->v.ota_pct);
        ui_set_chip(s_ota, buf, COL_INFO, COL_NEUTRAL);
    } else {
        ui_fmt_dur(d, sizeof(d), now);
        snprintf(buf, sizeof(buf), "up %s", d);
        ui_set_text(s_uptime, buf);
    }
}

static void refresh_page(int page)
{
    static ui_fault_t f[UI_FAULT_ROWS];
    const ui_model_t *m = snapshot();
    int64_t now = esp_timer_get_time();
    ui_faults(m, now, f);
    update_header(m, f, now);
    s_page_defs[page]->update(m, f, now);
}

static void show_page(int page)
{
    s_visible = page;
    for (int i = 0; i < PAGE_COUNT; i++) {
        set_hidden(s_pages[i], i != page);
        if (i == page) {
            lv_obj_add_state(s_tabs[i], LV_STATE_CHECKED);
        } else {
            lv_obj_remove_state(s_tabs[i], LV_STATE_CHECKED);
        }
    }
    refresh_page(page);  // never show values from the last time the page was visible
}

static void tab_cb(lv_event_t *e)
{
    show_page((int)(intptr_t)lv_event_get_user_data(e));
}

static void tab_bar(lv_obj_t *scr)
{
    for (int i = 0; i < PAGE_COUNT; i++) {
        lv_obj_t *b = lv_button_create(scr);
        lv_obj_remove_style_all(b);
        lv_obj_add_style(b, &st_tab, 0);
        lv_obj_add_style(b, &st_tab_pressed, LV_STATE_PRESSED);
        lv_obj_add_style(b, &st_tab_active, LV_STATE_CHECKED);
        lv_obj_set_pos(b, i * TAB_W, HDR_H + PAGE_H);
        bool last = i + 1 == PAGE_COUNT;  // the last tab takes the pixels left by the division
        lv_obj_set_size(b, last ? SCR_W - i * TAB_W : TAB_W, TAB_H);
        lv_obj_add_event_cb(b, tab_cb, LV_EVENT_CLICKED, (void *)(intptr_t)i);
        lv_obj_t *l = lv_label_create(b);
        lv_label_set_text(l, s_page_defs[i]->name);
        lv_obj_center(l);
        s_tabs[i] = b;
    }
}

static void refresh_cb(lv_timer_t *t)
{
    LV_UNUSED(t);
    refresh_page(s_visible);
}

static void ui_task(void *arg)
{
    LV_UNUSED(arg);
    for (;;) {
        uint32_t ms = lv_timer_handler();
        vTaskDelay(pdMS_TO_TICKS(ms < 1 ? 1 : (ms > 50 ? 50 : ms)));
    }
}

static void about_facts(void)
{
    ui_about_t a = {0};
    const esp_app_desc_t *d = esp_app_get_description();
    snprintf(a.version, sizeof(a.version), "%s", d->version);
    snprintf(a.built, sizeof(a.built), "%s %s", d->date, d->time);
    snprintf(a.idf, sizeof(a.idf), "%s", d->idf_ver);
    const esp_partition_t *p = esp_ota_get_running_partition();
    snprintf(a.slot, sizeof(a.slot), "%s", p ? p->label : "?");
    uint8_t mac[6] = {0};
    esp_efuse_mac_get_default(mac);
    snprintf(a.chip_id, sizeof(a.chip_id), "%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1],
             mac[2], mac[3], mac[4], mac[5]);
    esp_chip_info_t ci;
    esp_chip_info(&ci);
    snprintf(a.chip, sizeof(a.chip), "%s rev %d.%d", CONFIG_IDF_TARGET, ci.revision / 100,
             ci.revision % 100);
    a.boot_count = slop_boot_count();
    snprintf(a.reset_reason, sizeof(a.reset_reason), "%s", slop_boot_reset_reason());
    ui_page_about_set(&a);
}

bool ui_init(const board_lcd_t *lcd)
{
    if (lcd->panel == NULL) {
        return false;  // board_lcd already logged why
    }
    s_panel = lcd->panel;
    s_touch = lcd->touch;
    size_t bytes = BOARD_LCD_H_RES * DRAW_LINES * sizeof(uint16_t);
    void *buf = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (buf == NULL) {
        ESP_LOGW(TAG, "no draw buffer (%u B), screen off", (unsigned)bytes);
        return false;
    }
    lv_init();
    lv_tick_set_cb(tick_ms);
    lv_display_t *disp = lv_display_create(BOARD_LCD_H_RES, BOARD_LCD_V_RES);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    lv_display_set_flush_cb(disp, flush);
    lv_display_set_buffers(disp, buf, NULL, bytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
    if (s_touch != NULL) {
        lv_indev_t *in = lv_indev_create();
        lv_indev_set_type(in, LV_INDEV_TYPE_POINTER);
        lv_indev_set_read_cb(in, touch_read);
    }

    // Built here, before the LVGL task exists, so no other task touches LVGL yet.
    about_facts();
    ui_styles_init();
    lv_obj_t *scr = lv_display_get_screen_active(disp);
    lv_obj_set_style_bg_color(scr, COL_BG, 0);
    lv_obj_set_style_pad_all(scr, 0, 0);
    lv_obj_set_scrollable(scr, false);
    header(scr);
    for (int i = 0; i < PAGE_COUNT; i++) {
        s_pages[i] = ui_box(scr, 0, HDR_H, SCR_W, PAGE_H);
        s_page_defs[i]->build(s_pages[i], SLOP_ID_CONTROLLER);
    }
    tab_bar(scr);
    ui_view_init(&s_model.v, SLOP_ID_CONTROLLER);  // before the first draw: OTA idle, self set
    show_page(0);
    lv_timer_create(refresh_cb, VIEW_MS, NULL);

    if (xTaskCreatePinnedToCore(ui_task, "ui", TASK_STACK, NULL, TASK_PRIO, NULL, TASK_CORE) !=
        pdPASS) {
        ESP_LOGW(TAG, "no LVGL task, screen off");
        lv_deinit();
        heap_caps_free(buf);
        return false;
    }
    board_lcd_backlight(true);
    s_up = true;
    ESP_LOGI(TAG, "ui ready: %d pages, %d peers, %d outputs", PAGE_COUNT, UI_PEER_COUNT,
             UI_OUT_COUNT);
    return true;
}

void ui_update(const view_t *v)
{
    if (!s_up) {
        return;
    }
    int64_t now = esp_timer_get_time();
    portENTER_CRITICAL(&s_lock);
    ui_model_note(&s_model, v, now);
    portEXIT_CRITICAL(&s_lock);
}
