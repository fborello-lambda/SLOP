#include "slop_boot.h"

#include <stdbool.h>
#include <stdio.h>

#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "boot";
static uint32_t s_count;
static const char *s_reason = "unknown";

static const char *reason_str(esp_reset_reason_t r)
{
    switch (r) {
    case ESP_RST_POWERON: return "poweron";
    case ESP_RST_EXT: return "ext";
    case ESP_RST_SW: return "sw";
    case ESP_RST_PANIC: return "panic";
    case ESP_RST_INT_WDT: return "int_wdt";
    case ESP_RST_TASK_WDT: return "task_wdt";
    case ESP_RST_WDT: return "wdt";
    case ESP_RST_DEEPSLEEP: return "deepsleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    case ESP_RST_USB: return "usb";
    case ESP_RST_JTAG: return "jtag";
    case ESP_RST_EFUSE: return "efuse";
    case ESP_RST_PWR_GLITCH: return "pwr_glitch";
    case ESP_RST_CPU_LOCKUP: return "cpu_lockup";
    default: return "unknown";
    }
}

// Init NVS, erasing it once if the first init fails. False when NVS stays unusable.
static bool nvs_up(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_OK) {
        return true;
    }
    const esp_err_t first = err;
    // Erase only for a full or newer-format partition; any other error keeps the data.
    if (err != ESP_ERR_NVS_NO_FREE_PAGES && err != ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGE(TAG, "nvs unusable (%s), boot count stays 0", esp_err_to_name(err));
        return false;
    }
    esp_err_t erase = nvs_flash_erase();
    if (erase == ESP_OK) {
        err = nvs_flash_init();
    }
    if (erase != ESP_OK || err != ESP_OK) {
        ESP_LOGE(TAG, "nvs unusable (%s), boot count stays 0",
                 esp_err_to_name(erase != ESP_OK ? erase : err));
        return false;
    }
    ESP_LOGW(TAG, "nvs erased after %s, boot counter reset", esp_err_to_name(first));
    return true;
}

// Increment the boot count in NVS. On failure the count is what NVS held, or 0.
static void count_boot(void)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open("slop", NVS_READWRITE, &h);
    if (err == ESP_OK) {
        nvs_get_u32(h, "boots", &s_count);  // stays 0 if the key is missing
        s_count++;
        err = nvs_set_u32(h, "boots", s_count);
        if (err == ESP_OK) {
            err = nvs_commit(h);
        }
        nvs_close(h);
    }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "boot count not saved: %s", esp_err_to_name(err));
    }
}

void slop_boot_init(const char *board)
{
    if (nvs_up()) {
        count_boot();
    }
    s_reason = reason_str(esp_reset_reason());

    const esp_partition_t *run = esp_ota_get_running_partition();
    ESP_LOGI(TAG, "%s boot=%lu reset=%s slot=%s", board, (unsigned long)s_count, s_reason,
             run ? run->label : "?");
}

uint32_t slop_boot_count(void) { return s_count; }
const char *slop_boot_reset_reason(void) { return s_reason; }

void slop_boot_mark_valid(void)
{
    static bool s_marked;
    if (s_marked) {
        return;
    }
    s_marked = true;
    esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "mark valid: %s", esp_err_to_name(err));
        return;
    }
    ESP_LOGI(TAG, "app marked valid");
    // `slop ota` waits for this line (AGENTS.md, Serial OTA).
    const esp_partition_t *run = esp_ota_get_running_partition();
    printf("@O {\"valid\":\"%s\"}\n", run ? run->label : "?");
    fflush(stdout);
}
