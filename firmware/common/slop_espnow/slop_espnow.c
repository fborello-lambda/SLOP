#include "slop_espnow.h"

#include <stdio.h>
#include <string.h>
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_now.h"
#include "esp_timer.h"
#include "esp_wifi.h"

#define EVT_QUEUE_LEN 32

static const char *TAG = "espnow";

const uint8_t SLOP_BROADCAST_MAC[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

// Radio init steps in order. A failed attempt resumes at the step that failed.
typedef enum {
    STEP_QUEUE,
    STEP_NETIF,
    STEP_EVENT_LOOP,
    STEP_WIFI_INIT,
    STEP_WIFI_STORAGE,
    STEP_WIFI_MODE,
    STEP_WIFI_START,
    STEP_WIFI_PS,
    STEP_WIFI_CHANNEL,
    STEP_NOW_INIT,
    STEP_NOW_RECV_CB,
    STEP_NOW_SEND_CB,
    STEP_DONE,
} step_t;

static const char *const STEP_NAME[STEP_DONE] = {
    "event queue",       "esp_netif_init",       "esp_event_loop_create_default",
    "esp_wifi_init",     "esp_wifi_set_storage", "esp_wifi_set_mode",
    "esp_wifi_start",    "esp_wifi_set_ps",      "esp_wifi_set_channel",
    "esp_now_init",      "esp_now_register_recv_cb", "esp_now_register_send_cb",
};

static QueueHandle_t s_q;
static step_t s_step;
static volatile bool s_ready;
static uint32_t s_failures;
static int64_t s_last_try_us;
static volatile uint32_t s_overflows;
static volatile uint32_t s_rx_dropped;

// Runs in the Wi-Fi task. Copy and return: no logging, no blocking.
static void on_recv(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
    slop_evt_t e = {.kind = SLOP_EVT_RX, .t_us = esp_timer_get_time()};
    if (len < 0 || !slop_msg_unpack(data, (size_t)len, &e.msg)) {
        s_rx_dropped++;
        return;
    }
    memcpy(e.mac, info->src_addr, 6);
    e.rssi = info->rx_ctrl ? info->rx_ctrl->rssi : 0;
    if (xQueueSend(s_q, &e, 0) != pdTRUE) {
        s_overflows++;
    }
}

// Runs in the Wi-Fi task. Copy and return.
static void on_sent(const esp_now_send_info_t *info, esp_now_send_status_t status)
{
    slop_evt_t e = {.kind = SLOP_EVT_TX_DONE, .t_us = esp_timer_get_time(),
                    .ok = (status == ESP_NOW_SEND_SUCCESS)};
    if (info && info->des_addr) {
        memcpy(e.mac, info->des_addr, 6);
    }
    if (xQueueSend(s_q, &e, 0) != pdTRUE) {
        s_overflows++;
    }
}

static esp_err_t run_step(step_t step)
{
    esp_err_t err;
    switch (step) {
    case STEP_QUEUE:
        s_q = xQueueCreate(EVT_QUEUE_LEN, sizeof(slop_evt_t));
        return s_q ? ESP_OK : ESP_ERR_NO_MEM;
    case STEP_NETIF:
        err = esp_netif_init();
        return err == ESP_ERR_INVALID_STATE ? ESP_OK : err;  // already initialized
    case STEP_EVENT_LOOP:
        err = esp_event_loop_create_default();
        return err == ESP_ERR_INVALID_STATE ? ESP_OK : err;  // already created
    case STEP_WIFI_INIT: {
        wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
        return esp_wifi_init(&cfg);
    }
    case STEP_WIFI_STORAGE: return esp_wifi_set_storage(WIFI_STORAGE_RAM);
    case STEP_WIFI_MODE: return esp_wifi_set_mode(WIFI_MODE_STA);
    case STEP_WIFI_START: return esp_wifi_start();
    case STEP_WIFI_PS: return esp_wifi_set_ps(WIFI_PS_NONE);
    case STEP_WIFI_CHANNEL: return esp_wifi_set_channel(SLOP_ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
    case STEP_NOW_INIT: return esp_now_init();
    case STEP_NOW_RECV_CB: return esp_now_register_recv_cb(on_recv);
    case STEP_NOW_SEND_CB: return esp_now_register_send_cb(on_sent);
    default: return ESP_OK;
    }
}

// One attempt from the step that failed last. Logs one line on failure.
static esp_err_t attempt(void)
{
    s_last_try_us = esp_timer_get_time();
    while (s_step < STEP_DONE) {
        esp_err_t err = run_step(s_step);
        if (err != ESP_OK) {
            s_failures++;
            ESP_LOGE(TAG, "radio off: %s failed: %s (try %lu, next in %d ms)",
                     STEP_NAME[s_step], esp_err_to_name(err), (unsigned long)s_failures,
                     SLOP_ESPNOW_RETRY_MS);
            return err;
        }
        s_step++;
    }
    xQueueReset(s_q);  // drop events queued by callbacks during a partial init
    s_ready = true;
    if (s_failures > 0) {
        ESP_LOGI(TAG, "radio up after %lu failed tries", (unsigned long)s_failures);
    }
    return ESP_OK;
}

QueueHandle_t slop_espnow_init(void)
{
    attempt();
    return s_q;
}

esp_err_t slop_espnow_retry(void)
{
    if (s_ready) {
        return ESP_OK;
    }
    if (esp_timer_get_time() - s_last_try_us < (int64_t)SLOP_ESPNOW_RETRY_MS * 1000) {
        return ESP_ERR_INVALID_STATE;
    }
    return attempt();
}

bool slop_espnow_ready(void) { return s_ready; }

esp_err_t slop_espnow_add_peer(const uint8_t mac[6])
{
    if (!s_ready) {
        return ESP_ERR_INVALID_STATE;
    }
    esp_now_peer_info_t peer = {
        .channel = SLOP_ESPNOW_CHANNEL,
        .ifidx = WIFI_IF_STA,
        .encrypt = false,
    };
    memcpy(peer.peer_addr, mac, 6);
    if (esp_now_is_peer_exist(mac)) {
        return esp_now_mod_peer(&peer);
    }
    return esp_now_add_peer(&peer);
}

esp_err_t slop_espnow_del_peer(const uint8_t mac[6])
{
    if (!s_ready) {
        return ESP_ERR_INVALID_STATE;
    }
    if (!esp_now_is_peer_exist(mac)) {
        return ESP_OK;
    }
    return esp_now_del_peer(mac);
}

esp_err_t slop_espnow_send(const uint8_t mac[6], const slop_msg_t *msg)
{
    if (!s_ready) {
        return ESP_ERR_INVALID_STATE;
    }
    uint8_t buf[SLOP_MSG_SIZE];
    slop_msg_pack(msg, buf);
    return esp_now_send(mac, buf, sizeof buf);
}

uint32_t slop_espnow_queue_overflows(void) { return s_overflows; }
uint32_t slop_espnow_rx_dropped(void) { return s_rx_dropped; }

const char *slop_mac_str(const uint8_t mac[6], char *buf)
{
    snprintf(buf, 18, "%02x:%02x:%02x:%02x:%02x:%02x",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    return buf;
}
