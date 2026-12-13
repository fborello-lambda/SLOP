// Controller glue: LEVEL and PUMP_STATE in, generated logic_step, PUMP_CMD and STATE out.
#include <stdio.h>

#include "board_lcd.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "logic.h"
#include "slop_boot.h"
#include "slop_loop.h"
#include "slop_msg.h"
#include "slop_node.h"
#include "slop_ota.h"
#include "slop_seq.h"
#include "ui.h"

static const char *TAG = "ctrl";

typedef struct {
    slop_loop_t loop;
    logic_state_t state;
    logic_output_t out;
    uint8_t state_id;       // logic_state_id after the last step
    uint8_t sent_state_id;  // state id of the last STATE that went out
    bool pump_sent_valid;
    bool pump_sent_value;   // last PUMP_CMD that went out
    uint32_t steps;
    uint32_t state_sent;
    uint32_t pump_sent;
    slop_seq_t src[SLOP_ID_COUNT];  // LEVEL seq per sensor, PUMP_STATE seq for the bench
    uint32_t learned_seen;          // bench_learned at the last seq reset
    view_t view;
} glue_t;

// Copy what reached this board into the view. Display only: nothing here feeds the logic.
static void show(glue_t *g)
{
    view_t *v = &g->view;
    v->state_id = g->state_id;
    ui_view_outputs(v, &g->out);
    v->steps = g->steps;
    v->pump_cmd = g->pump_sent_value;
    v->pump_cmd_n = g->pump_sent;
    for (int i = 0; i < SLOP_ID_COUNT; i++) {
        v->seq[i] = g->src[i];
    }
    slop_node_stats_t st = slop_node_stats();
    ui_radio_t *r = &v->radio;
    r->radio = slop_node_radio_ready();
    r->bench = slop_node_bench_known();
    r->bench_mac_known = slop_node_bench_mac(r->bench_mac);
    r->rssi = slop_node_bench_rssi();
    r->tx_ok = st.tx_ok;
    r->tx_fail = st.tx_fail;
    r->rx_foreign = st.rx_foreign;
    r->bench_learned = st.bench_learned;
    r->hello_rx = st.hello_rx;
    r->hello_missed = st.hello_missed;
    ui_update(v);
}

// Glue only: call the logic, apply the Output. A STATE that did not go out is tried again at
// the next step.
static void step(glue_t *g, const logic_input_t *in)
{
    logic_step(&g->state, in, &g->out);
    g->steps++;
    uint8_t id = logic_state_id(&g->state);
    if (id != g->state_id) {
        ESP_LOGI(TAG, "state %u -> %u", g->state_id, id);
        g->state_id = id;
    }
    uint8_t seq;
    if (g->state_id != g->sent_state_id &&
        slop_loop_send(&g->loop, SLOP_MSG_STATE, g->state_id, &g->state_sent, &seq)) {
        g->sent_state_id = g->state_id;
        ESP_LOGI(TAG, "tx STATE seq=%u val=%u", seq, g->state_id);
    }
}

static void on_level(glue_t *g, const slop_msg_t *m)
{
    logic_input_t in = {.now_ms = slop_loop_now_ms()};
    if (m->src == SLOP_ID_TANK) {
        in.tank_msg = true;
        in.tank = m->value;
    } else if (m->src == SLOP_ID_CISTERN) {
        in.cistern_msg = true;
        in.cistern = m->value;
    } else {
        ESP_LOGW(TAG, "LEVEL from src %u ignored", m->src);
        return;
    }
    uint8_t gap = slop_seq_track(&g->src[m->src], m->seq);
    g->view.level[m->src] = m->value;
    g->view.level_n[m->src]++;
    ESP_LOGI(TAG, "rx LEVEL src=%s seq=%u val=%u gap=%u", slop_id_name(m->src), m->seq,
             m->value, gap);
    step(g, &in);
}

static void on_msg(glue_t *g, const slop_msg_t *m)
{
    // A new bench restarts every forwarded counter: start the seq trackers over.
    uint32_t learned = slop_node_stats().bench_learned;
    if (learned != g->learned_seen) {
        g->learned_seen = learned;
        for (int i = 0; i < SLOP_ID_COUNT; i++) {
            slop_seq_reset(&g->src[i]);
        }
    }
    if (m->type == SLOP_MSG_LEVEL) {
        on_level(g, m);
        return;
    }
    if (m->type == SLOP_MSG_PUMP_STATE && m->src == SLOP_ID_BENCH) {
        slop_seq_track(&g->src[SLOP_ID_BENCH], m->seq);
        g->view.pump_state = m->value != 0;
        g->view.pump_state_n++;
        show(g);
    }
    ESP_LOGI(TAG, "rx %s src=%s seq=%u val=%u", slop_type_name(m->type), slop_id_name(m->src),
             m->seq, m->value);
}

// Step with no message, then send the pump command the logic chose, every tick.
static void tick(glue_t *g)
{
    logic_input_t in = {.now_ms = slop_loop_now_ms()};
    step(g, &in);
    bool pump = g->out.pump;
    uint8_t seq;
    if (slop_loop_send(&g->loop, SLOP_MSG_PUMP_CMD, pump ? 1 : 0, &g->pump_sent, &seq)) {
        if (!g->pump_sent_valid || pump != g->pump_sent_value) {
            ESP_LOGI(TAG, "tx PUMP_CMD seq=%u val=%u", seq, pump);
        }
        g->pump_sent_valid = true;
        g->pump_sent_value = pump;
    }
    show(g);  // after the send, so the screen shows this tick's PUMP_CMD
}

static void summary(const glue_t *g)
{
    char fields[256];
    const slop_seq_t *t = &g->src[SLOP_ID_TANK];
    const slop_seq_t *c = &g->src[SLOP_ID_CISTERN];
    snprintf(fields, sizeof(fields),
             "tank rx=%lu gap=%lu dup=%lu cistern rx=%lu gap=%lu dup=%lu state=%u steps=%lu "
             "state_sent=%lu pump_sent=%lu",
             (unsigned long)t->rx, (unsigned long)t->gaps, (unsigned long)t->dup,
             (unsigned long)c->rx, (unsigned long)c->gaps, (unsigned long)c->dup, g->state_id,
             (unsigned long)g->steps, (unsigned long)g->state_sent, (unsigned long)g->pump_sent);
    slop_loop_summary(&g->loop, fields);
    ESP_LOGI(TAG, "heap internal free=%u min=%u largest=%u psram free=%u",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

void app_main(void)
{
    slop_boot_init("controller");
    // Before Wi-Fi: the panel bounce buffers need internal DMA RAM. No panel: run headless.
    board_lcd_t lcd;
    if (board_lcd_init(&lcd)) {
        ui_init(&lcd);
    }
    slop_node_init(SLOP_ID_CONTROLLER);
    slop_ota_start();

    static glue_t g;  // seq trackers and view: keep them off the main task stack
    ui_view_init(&g.view, SLOP_ID_CONTROLLER);
    logic_init(&g.state);
    g.state_id = logic_state_id(&g.state);
    g.sent_state_id = g.state_id;  // the initial state is not a change
    ESP_LOGI(TAG, "logic init, state %u", g.state_id);
    slop_loop_init(&g.loop, TAG, "controller");

    for (;;) {
        slop_msg_t m;
        switch (slop_loop_next(&g.loop, &m)) {
        case SLOP_LOOP_MSG:
            on_msg(&g, &m);
            break;
        case SLOP_LOOP_TICK:
            tick(&g);
            break;
        case SLOP_LOOP_SUMMARY:
            summary(&g);
            break;
        }
    }
}
