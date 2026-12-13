// Glue around the generated plant model in components/plant (quint/tank_pump/plant.qnt).
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define SIM_LEVEL_MAX 1000

typedef struct {
    int64_t now_ms;
    bool cmd_msg;
    bool cmd;
    bool relay;
    bool stuck;
} sim_input_t;

void sim_init(void);
void sim_reset(void);
bool sim_set(int tank, int cistern);
void sim_step(const sim_input_t *in, uint16_t *tank, uint16_t *cistern, bool *pump);
