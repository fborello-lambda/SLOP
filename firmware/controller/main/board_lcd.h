// Waveshare ESP32-S3-Touch-LCD-7 (800x480 RGB, CH422G expander, GT911 touch); headless if absent.
#pragma once

#include <stdbool.h>
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_touch.h"
#include "board_panel.h"

typedef struct {
    esp_lcd_panel_handle_t panel;  // NULL when headless
    esp_lcd_touch_handle_t touch;  // NULL when touch failed; the screen still works
} board_lcd_t;

// Bring up I2C, the expander, the RGB panel and touch. Never aborts. Returns false and logs one
// line when there is no panel; the caller then runs headless. Call before Wi-Fi starts: the
// bounce buffers need internal DMA RAM.
bool board_lcd_init(board_lcd_t *lcd);

// Backlight on or off (EXIO2). No-op without expander.
void board_lcd_backlight(bool on);
