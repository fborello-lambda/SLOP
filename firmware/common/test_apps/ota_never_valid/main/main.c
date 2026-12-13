// Runs the serial OTA receiver and never marks itself valid. See ../CMakeLists.txt.
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "slop_ota.h"

void app_main(void)
{
    slop_ota_start();
    const esp_partition_t *running = esp_ota_get_running_partition();
    for (;;) {
        esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
        esp_ota_get_state_partition(running, &state);
        ESP_LOGW("never_valid", "running %s, state %d, never marked valid", running->label,
                 (int)state);
        vTaskDelay(pdMS_TO_TICKS(5000));
    }
}
