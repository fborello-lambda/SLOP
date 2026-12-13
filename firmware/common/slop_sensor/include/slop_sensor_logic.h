// Adapter from a node's generated logic.h to slop_sensor_logic_t. Include it after logic.h,
// from one file of a node whose logic has Input { now_ms, sim } and Output { send, level }.
#ifdef SLOP_SENSOR_LOGIC_H
#error "include slop_sensor_logic.h from one file only: it holds the logic state"
#endif
#define SLOP_SENSOR_LOGIC_H

#include "slop_msg.h"
#include "slop_sensor.h"

static logic_state_t slop_sensor_state;

static uint8_t slop_sensor_logic_init(void)
{
    logic_init(&slop_sensor_state);
    return logic_state_id(&slop_sensor_state);
}

static slop_sensor_out_t slop_sensor_logic_step(int32_t now_ms, int32_t sim)
{
    const logic_input_t in = {.now_ms = now_ms, .sim = sim};
    logic_output_t out;
    logic_step(&slop_sensor_state, &in, &out);
    return (slop_sensor_out_t){
        .send = out.send, .level = out.level, .state_id = logic_state_id(&slop_sensor_state)};
}

static const slop_sensor_logic_t slop_sensor_logic = {
    .init = slop_sensor_logic_init,
    .step = slop_sensor_logic_step,
};
