#include "slop_sensor.h"

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "slop_boot.h"
#include "slop_espnow.h"
#include "slop_msg.h"
#include "slop_node.h"

static const char *TAG = "sensor";

#define TICK_US           (100 * 1000)        // glue tick: the logic also steps without a message
#define SUMMARY_PERIOD_US (10 * 1000 * 1000)  // one summary line per period

typedef struct {
    const slop_sensor_logic_t *logic;
    uint8_t state_id;       // logic_state_id after the last step
    uint8_t sent_state_id;  // state id of the last STATE that went out
    bool have_sim;
    int32_t sim;
    uint32_t sim_rx;
    uint32_t steps;
    uint32_t level_sent;
    uint32_t state_sent;
    uint32_t tx_skipped;  // sends skipped while the radio or the bench is down
    uint32_t tx_failed;   // sends the radio refused for another reason
} glue_t;

// Quiet: a skip or a failure is only counted, the summary line shows it.
static bool send(glue_t *g, uint8_t type, uint16_t value, uint32_t *count)
{
    esp_err_t err = slop_node_send(type, value, NULL);
    if (err == ESP_OK) {
        (*count)++;
        return true;
    }
    if (err == ESP_ERR_INVALID_STATE) {
        g->tx_skipped++;
    } else {
        if (g->tx_failed++ == 0) {
            ESP_LOGW(TAG, "send type=%u refused: %s (later failures only counted)", type,
                     esp_err_to_name(err));
        }
    }
    return false;
}

// Glue only: build the Input, call the logic, apply the Output. No step before the first SIM.
// A frozen SIM (bench gone) keeps stepping with the last value, as a frozen sensor would.
static void step(glue_t *g)
{
    if (!g->have_sim) {
        return;
    }
    int32_t now_ms = (int32_t)(esp_timer_get_time() / 1000);  // wraps after about 24.8 days
    slop_sensor_out_t out = g->logic->step(now_ms, g->sim);
    g->steps++;
    if (out.send) {
        // Not retried: the logic sends again on its own period. sim came from a uint16_t SIM.
        send(g, SLOP_MSG_LEVEL, (uint16_t)out.level, &g->level_sent);
    }
    if (out.state_id != g->state_id) {
        ESP_LOGI(TAG, "state %u -> %u", g->state_id, out.state_id);
        g->state_id = out.state_id;
    }
    // A STATE that did not go out is tried again at the next step.
    if (g->state_id != g->sent_state_id &&
        send(g, SLOP_MSG_STATE, g->state_id, &g->state_sent)) {
        g->sent_state_id = g->state_id;
    }
}

static void on_msg(glue_t *g, const slop_msg_t *m)
{
    if (m->type != SLOP_MSG_SIM) {
        return;  // the bench sends a sensor node nothing else it acts on
    }
    if (!g->have_sim) {
        ESP_LOGI(TAG, "first SIM %u", m->value);
    }
    g->have_sim = true;
    g->sim = m->value;
    g->sim_rx++;
}

static void summary(const glue_t *g, const char *name, int64_t now)
{
    slop_node_stats_t st = slop_node_stats();
    ESP_LOGI(TAG,
             "summary %s up=%llds boot=%lu reset=%s radio=%s bench=%s state=%u sim=%ld "
             "sim_rx=%lu steps=%lu level_sent=%lu state_sent=%lu tx_skipped=%lu tx_failed=%lu "
             "tx_ok=%lu tx_fail=%lu rx_foreign=%lu bench_learned=%lu hello_rx=%lu "
             "hello_missed=%lu hello_timeouts=%lu q_overflow=%lu",
             name, now / 1000000, (unsigned long)slop_boot_count(), slop_boot_reset_reason(),
             slop_node_radio_ready() ? "up" : "down", slop_node_bench_known() ? "yes" : "no",
             g->state_id, (long)g->sim, (unsigned long)g->sim_rx, (unsigned long)g->steps,
             (unsigned long)g->level_sent, (unsigned long)g->state_sent,
             (unsigned long)g->tx_skipped, (unsigned long)g->tx_failed, (unsigned long)st.tx_ok,
             (unsigned long)st.tx_fail, (unsigned long)st.rx_foreign,
             (unsigned long)st.bench_learned, (unsigned long)st.hello_rx,
             (unsigned long)st.hello_missed, (unsigned long)st.hello_timeouts,
             (unsigned long)slop_espnow_queue_overflows());
}

void slop_sensor_run(uint8_t node_id, const slop_sensor_logic_t *logic)
{
    const char *name = slop_id_name(node_id);
    slop_boot_init(name);
    slop_node_init(node_id);

    glue_t g = {.logic = logic};
    g.state_id = logic->init();
    g.sent_state_id = g.state_id;  // the initial state is not a change
    ESP_LOGI(TAG, "logic init, state %u", g.state_id);

    int64_t next_tick = esp_timer_get_time() + TICK_US;
    int64_t next_summary = esp_timer_get_time() + SUMMARY_PERIOD_US;

    for (;;) {
        if (slop_node_healthy()) {
            slop_boot_mark_valid();  // OTA health: bench learned and one send acked
        }
        int64_t now = esp_timer_get_time();
        int64_t wait_us = next_tick - now;
        slop_msg_t m;
        // slop_node_recv sleeps for the wait while the radio is down, so this never spins.
        if (wait_us > 0 && slop_node_recv(&m, pdMS_TO_TICKS(wait_us / 1000) + 1)) {
            on_msg(&g, &m);
            step(&g);
            continue;
        }

        now = esp_timer_get_time();
        if (now >= next_tick) {
            next_tick += TICK_US;
            if (next_tick < now) {
                next_tick = now + TICK_US;
            }
            step(&g);
        }
        if (now >= next_summary) {
            next_summary += SUMMARY_PERIOD_US;
            if (next_summary < now) {
                next_summary = now + SUMMARY_PERIOD_US;
            }
            summary(&g, name, now);
        }
    }
}
