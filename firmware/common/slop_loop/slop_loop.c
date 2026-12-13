#include "slop_loop.h"

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "slop_boot.h"
#include "slop_espnow.h"
#include "slop_node.h"

void slop_loop_init(slop_loop_t *l, const char *tag, const char *name)
{
    int64_t now = esp_timer_get_time();
    *l = (slop_loop_t){
        .tag = tag,
        .name = name,
        .next_tick_us = now + SLOP_LOOP_TICK_US,
        .next_summary_us = now + SLOP_LOOP_SUMMARY_US,
    };
}

static bool due(int64_t *next, int64_t period, int64_t now)
{
    if (now < *next) {
        return false;
    }
    *next += period;
    if (*next < now) {
        *next = now + period;
    }
    return true;
}

slop_loop_event_t slop_loop_next(slop_loop_t *l, slop_msg_t *m)
{
    for (;;) {
        if (slop_node_healthy()) {
            slop_boot_mark_valid();  // OTA health: bench learned and one send acked
        }
        int64_t now = esp_timer_get_time();
        if (due(&l->next_tick_us, SLOP_LOOP_TICK_US, now)) {
            return SLOP_LOOP_TICK;
        }
        if (due(&l->next_summary_us, SLOP_LOOP_SUMMARY_US, now)) {
            return SLOP_LOOP_SUMMARY;
        }
        // slop_node_recv sleeps for the wait while the radio is down, so this never spins.
        int64_t wait_us = l->next_tick_us - now;
        if (slop_node_recv(m, pdMS_TO_TICKS(wait_us / 1000) + 1)) {
            return SLOP_LOOP_MSG;
        }
    }
}

bool slop_loop_send(slop_loop_t *l, uint8_t type, uint16_t value, uint32_t *count,
                    uint8_t *seq_out)
{
    esp_err_t err = slop_node_send(type, value, seq_out);
    if (err == ESP_OK) {
        (*count)++;
        return true;
    }
    if (err == ESP_ERR_INVALID_STATE) {
        l->tx_skipped++;
    } else if (l->tx_failed++ == 0) {
        ESP_LOGW(l->tag, "send type=%u refused: %s (later failures only counted)", type,
                 esp_err_to_name(err));
    }
    return false;
}

int32_t slop_loop_now_ms(void)
{
    return (int32_t)(esp_timer_get_time() / 1000);
}

void slop_loop_summary(const slop_loop_t *l, const char *fields)
{
    slop_node_stats_t st = slop_node_stats();
    ESP_LOGI(l->tag,
             "summary %s up=%llds boot=%lu reset=%s radio=%s bench=%s %s tx_skipped=%lu "
             "tx_failed=%lu tx_ok=%lu tx_fail=%lu rx_foreign=%lu bench_learned=%lu hello_rx=%lu "
             "hello_missed=%lu hello_timeouts=%lu q_overflow=%lu",
             l->name, esp_timer_get_time() / 1000000, (unsigned long)slop_boot_count(),
             slop_boot_reset_reason(), slop_node_radio_ready() ? "up" : "down",
             slop_node_bench_known() ? "yes" : "no", fields, (unsigned long)l->tx_skipped,
             (unsigned long)l->tx_failed, (unsigned long)st.tx_ok, (unsigned long)st.tx_fail,
             (unsigned long)st.rx_foreign, (unsigned long)st.bench_learned,
             (unsigned long)st.hello_rx, (unsigned long)st.hello_missed,
             (unsigned long)st.hello_timeouts, (unsigned long)slop_espnow_queue_overflows());
}
