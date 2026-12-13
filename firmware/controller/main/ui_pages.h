// Page interface of the controller screen: build once, update while visible.
#pragma once

#include "lvgl.h"
#include "ui_logic.h"

// build() runs once on the LVGL task, on a page-sized box. update() runs on every refresh
// while the page is visible, and once when it is shown. `f` holds the ui_faults rows.
typedef struct {
    const char *name;
    void (*build)(lv_obj_t *page, uint8_t self);
    void (*update)(const ui_model_t *m, const ui_fault_t *f, int64_t now_us);
} ui_page_t;

extern const ui_page_t ui_page_status;
extern const ui_page_t ui_page_faults;
extern const ui_page_t ui_page_network;
extern const ui_page_t ui_page_about;

// Fixed facts for the ABOUT page, read once by ui.c.
typedef struct {
    char version[32];
    char built[32];
    char idf[32];
    char slot[17];
    char chip_id[18];
    char chip[32];
    uint32_t boot_count;
    char reset_reason[24];
} ui_about_t;

void ui_page_about_set(const ui_about_t *a);
