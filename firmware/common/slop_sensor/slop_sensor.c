#include "slop_sensor.h"

#include <stdio.h>

#include "esp_log.h"
#include "slop_boot.h"
#include "slop_loop.h"
#include "slop_msg.h"
#include "slop_node.h"
#include "slop_ota.h"

static const char *TAG = "sensor";

typedef struct {
    const slop_sensor_logic_t *logic;
    slop_loop_t loop;
    uint8_t state_id;       // logic_state_id after the last step
    uint8_t sent_state_id;  // state id of the last STATE that went out
    bool have_sim;
    int32_t sim;
    uint32_t sim_rx;
    uint32_t steps;
    uint32_t level_sent;
    uint32_t state_sent;
} glue_t;

// Glue only: build the Input, call the logic, apply the Output. No step before the first SIM.
// A frozen SIM (bench gone) keeps stepping with the last value, as a frozen sensor would.
static void step(glue_t *g)
{
    if (!g->have_sim) {
        return;
    }
    slop_sensor_out_t out = g->logic->step(slop_loop_now_ms(), g->sim);
    g->steps++;
    if (out.send) {
        // Not retried: the logic sends again on its own period. sim came from a uint16_t SIM.
        slop_loop_send(&g->loop, SLOP_MSG_LEVEL, (uint16_t)out.level, &g->level_sent, NULL);
    }
    if (out.state_id != g->state_id) {
        ESP_LOGI(TAG, "state %u -> %u", g->state_id, out.state_id);
        g->state_id = out.state_id;
    }
    // A STATE that did not go out is tried again at the next step.
    if (g->state_id != g->sent_state_id &&
        slop_loop_send(&g->loop, SLOP_MSG_STATE, g->state_id, &g->state_sent, NULL)) {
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

static void summary(const glue_t *g)
{
    char fields[128];
    snprintf(fields, sizeof(fields),
             "state=%u sim=%ld sim_rx=%lu steps=%lu level_sent=%lu state_sent=%lu", g->state_id,
             (long)g->sim, (unsigned long)g->sim_rx, (unsigned long)g->steps,
             (unsigned long)g->level_sent, (unsigned long)g->state_sent);
    slop_loop_summary(&g->loop, fields);
}

void slop_sensor_run(uint8_t node_id, const slop_sensor_logic_t *logic)
{
    const char *name = slop_id_name(node_id);
    slop_boot_init(name);
    slop_node_init(node_id);
    slop_ota_start();

    glue_t g = {.logic = logic};
    g.state_id = logic->init();
    g.sent_state_id = g.state_id;  // the initial state is not a change
    ESP_LOGI(TAG, "logic init, state %u", g.state_id);
    slop_loop_init(&g.loop, TAG, name);

    for (;;) {
        slop_msg_t m;
        switch (slop_loop_next(&g.loop, &m)) {
        case SLOP_LOOP_MSG:
            on_msg(&g, &m);
            step(&g);
            break;
        case SLOP_LOOP_TICK:
            step(&g);
            break;
        case SLOP_LOOP_SUMMARY:
            summary(&g);
            break;
        }
    }
}
