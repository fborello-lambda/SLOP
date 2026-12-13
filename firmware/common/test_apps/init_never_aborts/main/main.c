// Test app for issue 17. It forces the radio init to fail, then checks the board keeps running.
// The fault lives here, in the test app, never in the components.
#include <stdio.h>

#include "esp_log.h"
#include "nvs_flash.h"
#include "slop_boot.h"
#include "slop_msg.h"
#include "slop_node.h"

#define RESTORE_AFTER_S 12  // give NVS back so a later retry brings the radio up

void app_main(void)
{
    slop_boot_init("init_never_aborts");
    // Wi-Fi needs NVS: without it esp_wifi_init fails.
    ESP_LOGW("test", "forcing radio failure: nvs_flash_deinit=%s",
             esp_err_to_name(nvs_flash_deinit()));
    slop_node_init(SLOP_ID_TANK);

    for (unsigned n = 1;; n++) {
        slop_msg_t m;
        slop_node_recv(&m, pdMS_TO_TICKS(1000));  // sleeps 1 s also while the radio is down
        printf("alive n=%u radio=%d\n", n, slop_node_radio_ready() ? 1 : 0);
        if (n == RESTORE_AFTER_S) {
            ESP_LOGW("test", "restoring nvs: %s", esp_err_to_name(nvs_flash_init()));
        }
    }
}
