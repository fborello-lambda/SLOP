// Session state machine of the serial OTA receiver: what the board does with each frame.
// Pure C, no ESP-IDF. slop_ota.c gives it the real OTA, flash and SHA-256 calls through
// slop_ota_port_t; host_test/ gives it fakes, so every case runs on the laptop.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "slop_ota_frame.h"

// A transfer with no good frame for this long is dropped, so a lost host frees the slot.
#define SLOP_OTA_SESSION_IDLE_US (30LL * 1000 * 1000)

typedef enum {
    SLOP_OTA_PORT_OK,
    SLOP_OTA_PORT_FAIL,
    // begin: the running app is PENDING_VERIFY, so ESP-IDF refuses a new update.
    SLOP_OTA_PORT_PENDING_VERIFY,
    // end: the image is not a valid app for this chip.
    SLOP_OTA_PORT_BAD_IMAGE,
} slop_ota_port_result_t;

// The calls the session needs. `ctx` is passed back to each one.
typedef struct {
    void *ctx;
    // The slot an update goes to: its label and size. False if there is none.
    bool (*next_slot)(void *ctx, const char **label, uint32_t *size);
    slop_ota_port_result_t (*begin)(void *ctx);
    slop_ota_port_result_t (*write)(void *ctx, const uint8_t *data, uint16_t len);
    // Checks the image and frees the handle, also on failure.
    slop_ota_port_result_t (*end)(void *ctx);
    // Frees the handle of a transfer that does not finish.
    void (*abort)(void *ctx);
    slop_ota_port_result_t (*set_boot)(void *ctx);
    void (*sha_start)(void *ctx);
    void (*sha_update)(void *ctx, const uint8_t *data, uint16_t len);
    void (*sha_finish)(void *ctx, uint8_t out[SLOP_OTA_SHA256_LEN]);
    // One `@O` line. `err` NULL means ok; `slot` is added when not NULL.
    void (*reply)(void *ctx, uint16_t seq, const char *err, const char *slot);
    // A log line for a person, for example why a transfer was dropped.
    void (*note)(void *ctx, const char *what);
} slop_ota_port_t;

typedef struct {
    bool active;
    const char *slot;
    uint32_t size;
    uint32_t written;
    uint16_t next_seq;
    uint8_t sha[SLOP_OTA_SHA256_LEN];
    int64_t last_us;
} slop_ota_session_t;

typedef enum {
    SLOP_OTA_KEEP,     // carry on reading
    SLOP_OTA_RESTART,  // the new slot is selected and acked: restart into it
} slop_ota_action_t;

void slop_ota_session_init(slop_ota_session_t *s);

// Handles one frame with a good CRC. `now_us` is a monotonic clock.
slop_ota_action_t slop_ota_session_frame(slop_ota_session_t *s, const slop_ota_port_t *port,
                                         const slop_ota_frame_t *f, int64_t now_us);

// Answers a frame the parser refused: BAD_CRC gives "crc", BAD_LEN gives "len".
void slop_ota_session_refused(const slop_ota_port_t *port, slop_ota_parse_t why, uint16_t seq);

// Drops the transfer if no good frame came for SLOP_OTA_SESSION_IDLE_US. Call it on every
// loop, not only when a read times out: stray bytes must not keep a session alive.
// True if it dropped one.
bool slop_ota_session_idle(slop_ota_session_t *s, const slop_ota_port_t *port, int64_t now_us);
