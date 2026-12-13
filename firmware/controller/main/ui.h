// UI boundary: the glue hands the screen a view; B7 (#22) replaces the placeholder screen.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "board_lcd.h"

// What the screen shows. The glue fills it from logic outputs and received frames only.
typedef struct {
    uint8_t state_id;         // logic_state_id of the controller
    bool pump_cmd;            // last logic output
    bool pump_state;          // last PUMP_STATE from the bench
    bool have_tank, have_cistern;
    uint16_t tank, cistern;   // last LEVEL values, permille
    bool tank_fresh, cistern_fresh;
    bool bench;               // bench MAC known
} view_t;

// Start LVGL on the panel. Returns false and logs one line when there is no panel or LVGL
// fails; ui_update is then a no-op. Never aborts.
bool ui_init(const board_lcd_t *lcd);

// Hand the screen a new view. Copies it and returns at once; never blocks the glue on LVGL.
void ui_update(const view_t *v);
