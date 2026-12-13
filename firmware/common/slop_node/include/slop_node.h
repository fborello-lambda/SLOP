// Node side of the SLOP network: learn the bench MAC from its HELLO, answer every bench
// HELLO, send unicast only to the bench and drop every other frame. One seq per node.
// The node runs without the radio and retries it from slop_node_recv.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "slop_msg.h"

#define SLOP_NODE_BENCH_TIMEOUT_MS 10000  // forget a bench with no HELLO, frame or ack this long

typedef struct {
    uint32_t tx_ok;          // send acked by the MAC layer
    uint32_t tx_fail;        // send not acked, or the send call failed
    uint32_t rx_foreign;     // frames dropped because they did not come from the bench
    uint32_t bench_learned;  // times the bench MAC was learned
    uint32_t hello_rx;       // bench HELLO frames received
    uint32_t hello_missed;   // bench HELLOs missed, from the time between two
    uint32_t hello_timeouts; // HELLO gaps over the timeout that acks or frames bridged
} slop_node_stats_t;

// Start the radio. Never aborts: without the radio the node keeps running.
void slop_node_init(uint8_t my_id);

// Wait up to `wait` ticks for one message from the bench. Handles bench HELLO itself.
// While the radio is down it sleeps for `wait`, retries the radio and returns false.
bool slop_node_recv(slop_msg_t *out, TickType_t wait);

bool slop_node_radio_ready(void);
bool slop_node_bench_known(void);
bool slop_node_healthy(void);  // bench learned and one send acked: the OTA health condition

// Send one message to the bench. ESP_ERR_INVALID_STATE while the radio or the bench is down.
esp_err_t slop_node_send(uint8_t type, uint16_t value, uint8_t *seq_out);

slop_node_stats_t slop_node_stats(void);

// Call these from the task that calls slop_node_recv: they take no lock.
bool slop_node_bench_mac(uint8_t mac[6]);  // false while the bench is unknown
int8_t slop_node_bench_rssi(void);         // RSSI of the newest bench frame, 0 before one
