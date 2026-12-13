// USB Serial/JTAG `@C` command reader task.
#include "cmd.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "cmd";

static bench_cmd_ops_t s_ops;
static void *s_ctx;

static void handle_line(const char *line)
{
    uint32_t id = 0;
    bool ok = false;
    bool warn_no_id = false;
    if (bench_cmd_dispatch(line, &s_ops, s_ctx, &id, &ok, &warn_no_id)) {
        char out[96];
        if (bench_fmt_ack(out, sizeof(out), esp_timer_get_time() / 1000, id, ok) >= 0) {
            printf("%s\n", out);
        }
    } else if (warn_no_id) {
        ESP_LOGW(TAG, "no ack: no readable id in: %.80s", line);
    }
}

static void cmd_task(void *arg)
{
    (void)arg;
    bench_line_reader_t reader;
    bench_line_reader_init(&reader);
    uint8_t buf[64];
    for (;;) {
        int n = usb_serial_jtag_read_bytes(buf, sizeof(buf), portMAX_DELAY);
        if (n <= 0) {
            continue;
        }
        for (int i = 0; i < n; i++) {
            int rc = bench_line_feed(&reader, buf[i]);
            if (rc < 0) {
                ESP_LOGW(TAG, "no ack: line longer than %d bytes", BENCH_CMD_LINE_MAX - 1);
            } else if (rc > 0) {
                handle_line(reader.buf);
            }
        }
    }
}

esp_err_t cmd_start(const bench_cmd_ops_t *ops, void *ctx)
{
    if (ops != NULL) {
        s_ops = *ops;
    } else {
        s_ops = (bench_cmd_ops_t){0};
    }
    s_ctx = ctx;

    usb_serial_jtag_driver_config_t cfg = {.tx_buffer_size = 2048, .rx_buffer_size = 512};
    esp_err_t err = usb_serial_jtag_driver_install(&cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "usb serial jtag driver: %s", esp_err_to_name(err));
        return err;
    }
    // Route stdout through the driver so reader and printf never race; drops writes after 50 ms with no host.
    usb_serial_jtag_vfs_use_driver();
    if (xTaskCreate(cmd_task, "cmd", 4096, NULL, 5, NULL) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}
