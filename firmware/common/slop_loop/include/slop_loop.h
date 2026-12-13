// Loop plumbing shared by every node's glue: tick and summary timers, quiet sends, OTA health.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "slop_msg.h"

#define SLOP_LOOP_TICK_US    (100 * 1000)        // glue tick: the logic also steps without a message
#define SLOP_LOOP_SUMMARY_US (10 * 1000 * 1000)  // one summary line per period

typedef enum {
    SLOP_LOOP_MSG,      // a message from the bench is in *m
    SLOP_LOOP_TICK,     // the tick is due
    SLOP_LOOP_SUMMARY,  // the summary is due: call slop_loop_summary
} slop_loop_event_t;

typedef struct {
    const char *tag;         // log tag of the node's glue
    const char *name;        // board name in the summary
    int64_t next_tick_us;
    int64_t next_summary_us;
    uint32_t tx_skipped;  // sends skipped while the radio or the bench is down
    uint32_t tx_failed;   // sends the radio refused for another reason
} slop_loop_t;

// Start both timers from now. Call after slop_boot_init and slop_node_init.
void slop_loop_init(slop_loop_t *l, const char *tag, const char *name);

// Wait for the next event. Marks the OTA slot valid once slop_node_healthy. A late timer
// fires once and starts over from now: no burst of missed ticks. Never spins.
slop_loop_event_t slop_loop_next(slop_loop_t *l, slop_msg_t *m);

// Send one message. On success it counts *count and returns true. A skip or a failure is only
// counted; the first failure of the run is logged. seq_out may be NULL.
bool slop_loop_send(slop_loop_t *l, uint8_t type, uint16_t value, uint32_t *count,
                    uint8_t *seq_out);

// Board clock in ms for logic Input.now_ms. Wraps after about 24.8 days.
int32_t slop_loop_now_ms(void);

// One summary line: board and radio facts, then `fields` from the node, then the counters.
void slop_loop_summary(const slop_loop_t *l, const char *fields);
