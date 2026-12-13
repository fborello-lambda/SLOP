// Plant simulation wrapper for the bench hub.
#include "sim.h"

#include <stddef.h>
#include "plant.h"

#ifdef ESP_PLATFORM
#include "freertos/FreeRTOS.h"
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
#define SIM_LOCK()   portENTER_CRITICAL(&s_lock)
#define SIM_UNLOCK() portEXIT_CRITICAL(&s_lock)
#else
#define SIM_LOCK()   ((void)0)
#define SIM_UNLOCK() ((void)0)
#endif

static plant_state_t s_plant;

void sim_init(void)
{
    SIM_LOCK();
    plant_init(&s_plant);
    SIM_UNLOCK();
}

void sim_reset(void)
{
    sim_init();
}

bool sim_set(int tank, int cistern)
{
    if (tank < 0 || tank > SIM_LEVEL_MAX || cistern < 0 || cistern > SIM_LEVEL_MAX) {
        return false;
    }
    SIM_LOCK();
    s_plant.tank = tank;
    s_plant.cistern = cistern;
    SIM_UNLOCK();
    return true;
}

void sim_step(const sim_input_t *in, uint16_t *tank, uint16_t *cistern, bool *pump)
{
    if (in == NULL) {
        return;
    }
    const plant_input_t pin = {
        .now_ms = (int32_t)in->now_ms,
        .cmd_msg = in->cmd_msg,
        .cmd = in->cmd,
        .relay = in->relay,
        .stuck = in->stuck,
    };
    plant_output_t out;
    SIM_LOCK();
    plant_step(&s_plant, &pin, &out);
    SIM_UNLOCK();
    if (tank != NULL) {
        *tank = (uint16_t)out.tank;
    }
    if (cistern != NULL) {
        *cistern = (uint16_t)out.cistern;
    }
    if (pump != NULL) {
        *pump = out.pump;
    }
}
