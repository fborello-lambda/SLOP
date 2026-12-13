// LVGL heap in PSRAM (CONFIG_LV_USE_CUSTOM_MALLOC), so small LVGL blocks leave internal RAM to Wi-Fi.

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "lvgl.h"
#include "sdkconfig.h"

#if !CONFIG_LV_USE_CUSTOM_MALLOC
#error "LVGL must use the allocator in lv_mem_psram.c (CONFIG_LV_USE_CUSTOM_MALLOC=y in sdkconfig.defaults). Your sdkconfig is stale: delete firmware/controller/sdkconfig and rebuild."
#endif

static const char *TAG = "lv_mem";

#define LV_CAPS       (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
#define LV_CAPS_SPARE (MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)

void lv_mem_init(void) {}

void lv_mem_deinit(void) {}

lv_mem_pool_t lv_mem_add_pool(void *mem, size_t bytes)
{
    LV_UNUSED(mem);
    LV_UNUSED(bytes);
    return NULL;
}

void lv_mem_remove_pool(lv_mem_pool_t pool) { LV_UNUSED(pool); }

static void log_fail(const char *what, size_t size)
{
    ESP_LOGE(TAG, "%s of %u B in PSRAM failed (psram free=%u), using internal RAM", what,
             (unsigned)size, (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

void *lv_malloc_core(size_t size)
{
    void *p = heap_caps_malloc(size, LV_CAPS);
    if (p == NULL && size > 0) {
        log_fail("malloc", size);
        p = heap_caps_malloc(size, LV_CAPS_SPARE);
    }
    return p;
}

void *lv_realloc_core(void *p, size_t new_size)
{
    void *n = heap_caps_realloc(p, new_size, LV_CAPS);
    if (n == NULL && new_size > 0) {
        log_fail("realloc", new_size);
        n = heap_caps_realloc(p, new_size, LV_CAPS_SPARE);
    }
    return n;
}

// heap_caps_free frees a block from either region.
void lv_free_core(void *p) { heap_caps_free(p); }

// No pool to report on: LVGL gets zeros, not stack garbage.
void lv_mem_monitor_core(lv_mem_monitor_t *mon_p) { lv_memzero(mon_p, sizeof(*mon_p)); }

lv_result_t lv_mem_test_core(void) { return LV_RESULT_OK; }
