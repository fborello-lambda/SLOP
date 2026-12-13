// ESP-IDF glue of the serial OTA receiver: the console driver, the task, and the OTA, flash
// and SHA-256 calls behind slop_ota_port_t. The frame rules live in slop_ota_session.c and
// slop_ota_frame.c, which the host test builds on the laptop.
#include "slop_ota.h"

#include <stdbool.h>
#include <stdio.h>

#include "esp_err.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "mbedtls/sha256.h"
#include "sdkconfig.h"
#include "slop_ota_frame.h"
#include "slop_ota_session.h"

#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#elif CONFIG_ESP_CONSOLE_UART
#include "driver/uart.h"
#include "driver/uart_vfs.h"
#else
#error "slop_ota reads the console port: set a UART or USB Serial/JTAG console"
#endif

static const char *TAG = "ota";

// Driver RX buffer: one 1037-byte frame waits here while the task writes flash.
#define RX_BUF_LEN       4096
// A frame that stops this long is dropped (AGENTS.md, Serial OTA).
#define FRAME_GAP_US     (500 * 1000)
// Short: the host sends nothing until the ack, so the tail of each frame waits this long.
#define READ_WAIT_TICKS  pdMS_TO_TICKS(10)
// Lets the last ack line leave the port before the restart.
#define RESTART_DELAY_MS 500
// esp_ota_end, mbedtls and printf run here. log_stack() prints the measured high-water mark.
#define TASK_STACK       8192

typedef struct {
    esp_ota_handle_t handle;
    const esp_partition_t *slot;
    mbedtls_sha256_context sha;
    bool sha_live;
} esp_port_t;

// One receiver task owns all three.
static esp_port_t s_esp;
static slop_ota_session_t s_ses;
static slop_ota_parser_t s_parser;

static bool p_next_slot(void *ctx, const char **label, uint32_t *size)
{
    esp_port_t *e = ctx;
    e->slot = esp_ota_get_next_update_partition(NULL);
    if (e->slot == NULL) {
        return false;
    }
    *label = e->slot->label;
    *size = e->slot->size;
    return true;
}

static slop_ota_port_result_t p_begin(void *ctx)
{
    esp_port_t *e = ctx;
    // Sequential writes erase one sector at a time, so no frame waits for a whole-slot erase.
    esp_err_t err = esp_ota_begin(e->slot, OTA_WITH_SEQUENTIAL_WRITES, &e->handle);
    if (err == ESP_OK) {
        return SLOP_OTA_PORT_OK;
    }
    ESP_LOGW(TAG, "esp_ota_begin: %s", esp_err_to_name(err));
    // ESP-IDF refuses a new update while the running app is PENDING_VERIFY.
    return err == ESP_ERR_OTA_ROLLBACK_INVALID_STATE ? SLOP_OTA_PORT_PENDING_VERIFY
                                                      : SLOP_OTA_PORT_FAIL;
}

static slop_ota_port_result_t p_write(void *ctx, const uint8_t *data, uint16_t len)
{
    esp_port_t *e = ctx;
    esp_err_t err = esp_ota_write(e->handle, data, len);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "esp_ota_write: %s", esp_err_to_name(err));
        return SLOP_OTA_PORT_FAIL;
    }
    return SLOP_OTA_PORT_OK;
}

static void sha_free(esp_port_t *e)
{
    if (e->sha_live) {
        mbedtls_sha256_free(&e->sha);
        e->sha_live = false;
    }
}

static slop_ota_port_result_t p_end(void *ctx)
{
    esp_port_t *e = ctx;
    sha_free(e);
    // esp_ota_end checks the image format, its chip id and its own hash. It frees the handle
    // on failure too.
    esp_err_t err = esp_ota_end(e->handle);
    if (err == ESP_OK) {
        return SLOP_OTA_PORT_OK;
    }
    ESP_LOGW(TAG, "esp_ota_end: %s", esp_err_to_name(err));
    return err == ESP_ERR_OTA_VALIDATE_FAILED ? SLOP_OTA_PORT_BAD_IMAGE : SLOP_OTA_PORT_FAIL;
}

static void p_abort(void *ctx)
{
    esp_port_t *e = ctx;
    sha_free(e);
    esp_ota_abort(e->handle);
}

static slop_ota_port_result_t p_set_boot(void *ctx)
{
    esp_port_t *e = ctx;
    esp_err_t err = esp_ota_set_boot_partition(e->slot);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "esp_ota_set_boot_partition: %s", esp_err_to_name(err));
        return SLOP_OTA_PORT_FAIL;
    }
    return SLOP_OTA_PORT_OK;
}

static void p_sha_start(void *ctx)
{
    esp_port_t *e = ctx;
    sha_free(e);
    mbedtls_sha256_init(&e->sha);
    mbedtls_sha256_starts(&e->sha, 0);
    e->sha_live = true;
}

static void p_sha_update(void *ctx, const uint8_t *data, uint16_t len)
{
    esp_port_t *e = ctx;
    mbedtls_sha256_update(&e->sha, data, len);
}

static void p_sha_finish(void *ctx, uint8_t out[SLOP_OTA_SHA256_LEN])
{
    esp_port_t *e = ctx;
    mbedtls_sha256_finish(&e->sha, out);
    sha_free(e);
}

// One line per frame, one printf, so it does not mix with log lines of other tasks.
static void p_reply(void *ctx, uint16_t seq, const char *err, const char *slot)
{
    (void)ctx;
    if (err != NULL) {
        printf("@O {\"seq\":%u,\"ok\":false,\"err\":\"%s\"}\n", seq, err);
    } else if (slot != NULL) {
        printf("@O {\"seq\":%u,\"ok\":true,\"slot\":\"%s\"}\n", seq, slot);
    } else {
        printf("@O {\"seq\":%u,\"ok\":true}\n", seq);
    }
    fflush(stdout);
}

static void p_note(void *ctx, const char *what)
{
    (void)ctx;
    ESP_LOGW(TAG, "%s", what);
}

static const slop_ota_port_t s_port = {
    .ctx = &s_esp,
    .next_slot = p_next_slot,
    .begin = p_begin,
    .write = p_write,
    .end = p_end,
    .abort = p_abort,
    .set_boot = p_set_boot,
    .sha_start = p_sha_start,
    .sha_update = p_sha_update,
    .sha_finish = p_sha_finish,
    .reply = p_reply,
    .note = p_note,
};

static bool port_init(void)
{
    esp_err_t err;
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
    usb_serial_jtag_driver_config_t cfg = {.tx_buffer_size = 1024, .rx_buffer_size = RX_BUF_LEN};
    err = usb_serial_jtag_driver_install(&cfg);
    if (err == ESP_OK) {
        // printf and the ESP log go through the driver too, so they never write the FIFO
        // behind its back.
        usb_serial_jtag_vfs_use_driver();
    }
#else
    err = uart_driver_install(CONFIG_ESP_CONSOLE_UART_NUM, RX_BUF_LEN, 0, 0, NULL, 0);
    if (err == ESP_OK) {
        uart_vfs_dev_use_driver(CONFIG_ESP_CONSOLE_UART_NUM);
    }
#endif
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "console driver: %s, no serial OTA", esp_err_to_name(err));
        return false;
    }
    return true;
}

static int port_read(uint8_t *buf, size_t len, TickType_t wait)
{
#if CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
    return usb_serial_jtag_read_bytes(buf, len, wait);
#else
    // Take what is buffered without waiting; wait only when nothing is.
    size_t ready = 0;
    uart_get_buffered_data_len(CONFIG_ESP_CONSOLE_UART_NUM, &ready);
    if (ready > 0) {
        return uart_read_bytes(CONFIG_ESP_CONSOLE_UART_NUM, buf, ready < len ? ready : len, 0);
    }
    return uart_read_bytes(CONFIG_ESP_CONSOLE_UART_NUM, buf, 1, wait);
#endif
}

static void log_stack(const char *when)
{
    ESP_LOGI(TAG, "stack high-water %s: %u of %u bytes never used", when,
             (unsigned)uxTaskGetStackHighWaterMark(NULL), (unsigned)TASK_STACK);
}

static void on_frame(const slop_ota_frame_t *f)
{
    slop_ota_action_t act = slop_ota_session_frame(&s_ses, &s_port, f, esp_timer_get_time());
    if (f->type == SLOP_OTA_BEGIN && s_ses.active && s_ses.next_seq == 1) {
        ESP_LOGI(TAG, "transfer of %lu bytes into %s", (unsigned long)s_ses.size, s_ses.slot);
    } else if (f->type == SLOP_OTA_DATA && f->seq == 1 && s_ses.next_seq == 2) {
        log_stack("after the first DATA");
    }
    if (act == SLOP_OTA_RESTART) {
        log_stack("after END");
        ESP_LOGI(TAG, "image of %lu bytes checked, %s selected, restarting",
                 (unsigned long)s_ses.size, s_ses.slot);
        vTaskDelay(pdMS_TO_TICKS(RESTART_DELAY_MS));
        esp_restart();
    }
}

static void ota_task(void *arg)
{
    (void)arg;
    uint8_t buf[256];
    slop_ota_parser_reset(&s_parser);
    slop_ota_session_init(&s_ses);
    int64_t last_rx = esp_timer_get_time();
    for (;;) {
        int n = port_read(buf, sizeof(buf), READ_WAIT_TICKS);
        int64_t now = esp_timer_get_time();
        if (n > 0) {
            last_rx = now;
        } else if (slop_ota_parser_busy(&s_parser) && now - last_rx > FRAME_GAP_US) {
            slop_ota_parser_reset(&s_parser);
        }
        for (int i = 0; i < n; i++) {
            slop_ota_parse_t r = slop_ota_parser_feed(&s_parser, buf[i]);
            if (r == SLOP_OTA_PARSE_FRAME) {
                on_frame(&s_parser.frame);
            } else if (r != SLOP_OTA_PARSE_MORE) {
                slop_ota_session_refused(&s_port, r, s_parser.frame.seq);
            }
        }
        // Every loop: stray bytes must not keep a dead transfer alive.
        slop_ota_session_idle(&s_ses, &s_port, esp_timer_get_time());
    }
}

void slop_ota_start(void)
{
    if (!port_init()) {
        return;
    }
    if (xTaskCreate(ota_task, "slop_ota", TASK_STACK, NULL, tskIDLE_PRIORITY + 1, NULL) != pdPASS) {
        ESP_LOGE(TAG, "no memory for the receiver task, no serial OTA");
        return;
    }
    ESP_LOGI(TAG, "serial OTA receiver on the console port");
}
