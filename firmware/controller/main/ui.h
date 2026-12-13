// UI boundary: the glue hands the screen a view_t (ui_logic.h); only the LVGL task touches LVGL.
#pragma once

#include <stdbool.h>
#include "board_lcd.h"
#include "ui_logic.h"

// Start LVGL on the panel. Returns false and logs one line when there is no panel or LVGL
// fails; ui_update is then a no-op. Never aborts.
bool ui_init(const board_lcd_t *lcd);

// Hand the screen a new view. Copies it under a spinlock and returns at once; never calls LVGL.
void ui_update(const view_t *v);
