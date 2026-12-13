// ESP-NOW radio of every SLOP board: station mode, channel 1, no access point, no power save.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "slop_msg.h"

#define SLOP_ESPNOW_CHANNEL  1
#define SLOP_ESPNOW_RETRY_MS 5000  // least time between two radio init attempts

typedef enum {
    SLOP_EVT_RX = 0,  // a valid 6-byte frame arrived
    SLOP_EVT_TX_DONE, // the send callback of an earlier send fired
} slop_evt_kind_t;

typedef struct {
    slop_evt_kind_t kind;
    uint8_t mac[6];   // RX: sender MAC. TX_DONE: destination MAC.
    int64_t t_us;     // esp_timer time in the callback
    slop_msg_t msg;   // RX only
    int8_t rssi;      // RX only
    bool ok;          // TX_DONE only: the MAC layer got an ack, or the broadcast went out
} slop_evt_t;

extern const uint8_t SLOP_BROADCAST_MAC[6];

// Create the event queue and try the radio once. Never aborts: on failure it logs one line
// and the board runs without the radio. Call slop_boot_init first (Wi-Fi needs NVS).
QueueHandle_t slop_espnow_init(void);

// Try the radio again if it is down, at most once per SLOP_ESPNOW_RETRY_MS. ESP_OK when up.
esp_err_t slop_espnow_retry(void);

// True once every radio step succeeded.
bool slop_espnow_ready(void);

// These fail with ESP_ERR_INVALID_STATE while the radio is down.
esp_err_t slop_espnow_add_peer(const uint8_t mac[6]);
esp_err_t slop_espnow_del_peer(const uint8_t mac[6]);  // a MAC that is no peer is OK
esp_err_t slop_espnow_send(const uint8_t mac[6], const slop_msg_t *msg);

uint32_t slop_espnow_queue_overflows(void);  // events lost to a full queue
uint32_t slop_espnow_rx_dropped(void);       // frames of a bad length or version

// "aa:bb:cc:dd:ee:ff". buf holds 18 bytes.
const char *slop_mac_str(const uint8_t mac[6], char *buf);
