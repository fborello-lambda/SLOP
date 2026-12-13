// Glue loop shared by the sensor nodes: boot, radio, SIM in, step the logic, LEVEL and STATE out.
// The logic is not linked here: each node passes its own through slop_sensor_logic_t.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// One step of the generated logic, seen through the node's Output.
typedef struct {
    bool send;         // Output.send: send one LEVEL in this step
    int32_t level;     // Output.level: the LEVEL value
    uint8_t state_id;  // logic_state_id after the step
} slop_sensor_out_t;

typedef struct {
    uint8_t (*init)(void);                                   // logic_init, returns the state id
    slop_sensor_out_t (*step)(int32_t now_ms, int32_t sim);  // logic_step with Input { now_ms, sim }
} slop_sensor_logic_t;

// Never returns. node_id comes from slop.toml. Never aborts: without the radio it keeps stepping.
void slop_sensor_run(uint8_t node_id, const slop_sensor_logic_t *logic);
