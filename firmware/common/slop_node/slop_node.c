#include "slop_node.h"

#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/task.h"
#include "slop_espnow.h"

static const char *TAG = "node";

// The bench seq also counts SIM and PUMP_STATE, so missed HELLOs come from time, not seq.
#define BENCH_HELLO_PERIOD_US (1000 * 1000)

static QueueHandle_t s_q;
static uint8_t s_id;
static uint8_t s_seq;
static bool s_bench_known;
static uint8_t s_bench_mac[6];
static int8_t s_bench_rssi;
static int64_t s_last_hello_us;
static int64_t s_last_alive_us;  // last bench HELLO, bench frame or acked send to the bench
static bool s_hello_timeout_counted;
static slop_node_stats_t s_stats;

void slop_node_init(uint8_t my_id)
{
    s_id = my_id;
    s_q = slop_espnow_init();
    ESP_LOGI(TAG, "%s (id %u) waiting for bench HELLO on channel %d%s", slop_id_name(my_id),
             my_id, SLOP_ESPNOW_CHANNEL, slop_espnow_ready() ? "" : ", radio off");
}

static bool timed_out(int64_t since_us, int64_t now_us)
{
    return now_us - since_us > (int64_t)SLOP_NODE_BENCH_TIMEOUT_MS * 1000;
}

static bool bench_silent(int64_t now_us) { return timed_out(s_last_alive_us, now_us); }

static void bench_alive(int64_t t_us)
{
    if (t_us > s_last_alive_us) {
        s_last_alive_us = t_us;
    }
}

static void forget_bench_if_silent(void)
{
    if (!s_bench_known) {
        return;
    }
    int64_t now = esp_timer_get_time();
    if (bench_silent(now)) {
        s_bench_known = false;
        ESP_LOGW(TAG, "no frame or ack from bench for %d ms, bench lost",
                 SLOP_NODE_BENCH_TIMEOUT_MS);
    } else if (!s_hello_timeout_counted && timed_out(s_last_hello_us, now)) {
        s_hello_timeout_counted = true;  // HELLO alone would have lost the bench here
        s_stats.hello_timeouts++;
    }
}

bool slop_node_radio_ready(void) { return slop_espnow_ready(); }

bool slop_node_bench_known(void)
{
    forget_bench_if_silent();
    return s_bench_known;
}

bool slop_node_healthy(void) { return s_stats.bench_learned > 0 && s_stats.tx_ok > 0; }

slop_node_stats_t slop_node_stats(void) { return s_stats; }

bool slop_node_bench_mac(uint8_t mac[6])
{
    if (!slop_node_bench_known()) {
        return false;
    }
    memcpy(mac, s_bench_mac, 6);
    return true;
}

int8_t slop_node_bench_rssi(void) { return s_bench_rssi; }

esp_err_t slop_node_send(uint8_t type, uint16_t value, uint8_t *seq_out)
{
    if (!slop_espnow_ready() || !s_bench_known) {
        return ESP_ERR_INVALID_STATE;
    }
    slop_msg_t m = {.ver = SLOP_MSG_VER, .type = type, .src = s_id, .seq = s_seq, .value = value};
    esp_err_t err = slop_espnow_send(s_bench_mac, &m);
    if (err != ESP_OK) {
        s_stats.tx_fail++;
        return err;
    }
    if (seq_out) {
        *seq_out = s_seq;
    }
    s_seq++;  // wraps at 255
    return ESP_OK;
}

static void count_missed_hello(const slop_evt_t *e)
{
    int64_t periods = (e->t_us - s_last_hello_us + BENCH_HELLO_PERIOD_US / 2) / BENCH_HELLO_PERIOD_US;
    if (periods > 1) {
        s_stats.hello_missed += (uint32_t)(periods - 1);
    }
}

static void on_bench_hello(const slop_evt_t *e)
{
    bool learn = !s_bench_known || memcmp(e->mac, s_bench_mac, 6) != 0;
    s_stats.hello_rx++;
    if (!learn) {
        count_missed_hello(e);
    }
    s_last_hello_us = e->t_us;
    s_hello_timeout_counted = false;
    s_bench_rssi = e->rssi;
    bench_alive(e->t_us);
    if (learn) {
        char buf[18];
        if (memcmp(e->mac, s_bench_mac, 6) != 0) {
            slop_espnow_del_peer(s_bench_mac);  // the old bench, if there was one
        }
        memcpy(s_bench_mac, e->mac, 6);
        esp_err_t err = slop_espnow_add_peer(s_bench_mac);
        if (err != ESP_OK) {
            s_bench_known = false;
            ESP_LOGE(TAG, "add bench peer: %s", esp_err_to_name(err));
            return;
        }
        s_bench_known = true;
        s_stats.bench_learned++;
        ESP_LOGI(TAG, "bench MAC %s learned, rssi %d", slop_mac_str(s_bench_mac, buf), e->rssi);
    }
    // Answer every bench HELLO, so the bench (re)learns this node within one second.
    slop_node_send(SLOP_MSG_HELLO, 0, NULL);
}

// Handle one radio event. True when it is a bench message for the caller.
static bool on_event(const slop_evt_t *e, slop_msg_t *out)
{
    if (e->kind == SLOP_EVT_TX_DONE) {
        if (e->ok) {
            s_stats.tx_ok++;
            if (s_bench_known && memcmp(e->mac, s_bench_mac, 6) == 0) {
                bench_alive(e->t_us);  // a MAC ack from the bench proves its radio is up
            }
        } else {
            s_stats.tx_fail++;
        }
        return false;
    }
    if (e->msg.type == SLOP_MSG_HELLO && e->msg.src == SLOP_ID_BENCH) {
        // A second bench is ignored while the known one is alive.
        if (!s_bench_known || memcmp(e->mac, s_bench_mac, 6) == 0 || bench_silent(e->t_us)) {
            on_bench_hello(e);
        } else {
            s_stats.rx_foreign++;
        }
        return false;
    }
    if (!s_bench_known || memcmp(e->mac, s_bench_mac, 6) != 0) {
        s_stats.rx_foreign++;
        return false;
    }
    bench_alive(e->t_us);
    s_bench_rssi = e->rssi;
    *out = e->msg;
    return true;
}

bool slop_node_recv(slop_msg_t *out, TickType_t wait)
{
    const TickType_t start = xTaskGetTickCount();
    for (;;) {
        TickType_t spent = xTaskGetTickCount() - start;
        TickType_t left = spent >= wait ? 0 : wait - spent;
        if (slop_espnow_retry() != ESP_OK) {
            // Radio down: sleep, never spin. Wake up in time for the next retry.
            if (left == 0) {
                return false;
            }
            TickType_t nap = pdMS_TO_TICKS(SLOP_ESPNOW_RETRY_MS);
            vTaskDelay(left < nap ? left : nap);
            continue;
        }
        if (s_q == NULL) {
            s_q = slop_espnow_init();  // the radio came up after slop_node_init
        }
        forget_bench_if_silent();
        slop_evt_t e;
        if (xQueueReceive(s_q, &e, left) != pdTRUE) {
            return false;
        }
        if (on_event(&e, out)) {
            return true;
        }
    }
}
