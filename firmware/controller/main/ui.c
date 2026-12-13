#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lvgl.h"

static const char *TAG = "ui";

#define DRAW_LINES   48
#define VIEW_MS      200   // how often the screen picks up the last view
#define TASK_STACK   (8 * 1024)
#define TASK_PRIO    2
#define TASK_CORE    1     // Wi-Fi runs on core 0

static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static view_t s_view;
static bool s_dirty;
static bool s_up;
static esp_lcd_panel_handle_t s_panel;
static esp_lcd_touch_handle_t s_touch;
static lv_obj_t *s_label;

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

static const char *level(bool have, uint16_t v, bool fresh, char *buf, size_t len)
{
    if (!have) {
        return "-";
    }
    snprintf(buf, len, "%u%s", v, fresh ? "" : " (stale)");
    return buf;
}

// Placeholder status screen: one label. B7 (#22) replaces it with the pages from the spec.
static void show(lv_timer_t *t)
{
    LV_UNUSED(t);
    view_t v;
    portENTER_CRITICAL(&s_lock);
    bool dirty = s_dirty;
    v = s_view;
    s_dirty = false;
    portEXIT_CRITICAL(&s_lock);
    if (!dirty) {
        return;
    }
    char tank[24], cistern[24];
    lv_label_set_text_fmt(s_label,
                          "controller state %u\npump cmd %s, relay %s\ntank %s\ncistern %s\n"
                          "bench %s",
                          v.state_id, v.pump_cmd ? "on" : "off", v.pump_state ? "on" : "off",
                          level(v.have_tank, v.tank, v.tank_fresh, tank, sizeof(tank)),
                          level(v.have_cistern, v.cistern, v.cistern_fresh, cistern,
                                sizeof(cistern)),
                          v.bench ? "yes" : "no");
}

static void ui_task(void *arg)
{
    LV_UNUSED(arg);
    for (;;) {
        uint32_t ms = lv_timer_handler();
        vTaskDelay(pdMS_TO_TICKS(ms < 1 ? 1 : (ms > 50 ? 50 : ms)));
    }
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
    s_label = lv_label_create(lv_screen_active());
    lv_obj_set_style_text_font(s_label, &lv_font_montserrat_20, 0);
    lv_label_set_text(s_label, "controller: waiting for logic");
    lv_obj_center(s_label);
    lv_timer_create(show, VIEW_MS, NULL);
    if (xTaskCreatePinnedToCore(ui_task, "ui", TASK_STACK, NULL, TASK_PRIO, NULL, TASK_CORE) !=
        pdPASS) {
        ESP_LOGW(TAG, "no LVGL task, screen off");
        lv_deinit();
        heap_caps_free(buf);
        s_label = NULL;
        return false;
    }
    board_lcd_backlight(true);
    s_up = true;
    ESP_LOGI(TAG, "screen up");
    return true;
}

void ui_update(const view_t *v)
{
    if (!s_up) {
        return;
    }
    portENTER_CRITICAL(&s_lock);
    s_view = *v;
    s_dirty = true;
    portEXIT_CRITICAL(&s_lock);
}
