// Frame parser of the serial OTA path. The frame table lives only in AGENTS.md, Interfaces,
// Serial OTA. Pure C, no ESP-IDF: host_test/ builds it on the laptop.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define SLOP_OTA_MAGIC        "SOTA"
#define SLOP_OTA_MAGIC_LEN    4
#define SLOP_OTA_MAX_PAYLOAD  1024
#define SLOP_OTA_SHA256_LEN   32
#define SLOP_OTA_BEGIN_LEN    (4 + SLOP_OTA_SHA256_LEN)

enum {
    SLOP_OTA_BEGIN = 1,
    SLOP_OTA_DATA = 2,
    SLOP_OTA_END = 3,
    SLOP_OTA_ABORT = 4,
};

typedef struct {
    uint8_t type;
    uint16_t seq;
    uint16_t len;
    uint8_t payload[SLOP_OTA_MAX_PAYLOAD];
} slop_ota_frame_t;

typedef enum {
    SLOP_OTA_PARSE_MORE,     // no complete frame yet
    SLOP_OTA_PARSE_FRAME,    // `frame` holds a frame with a good CRC
    SLOP_OTA_PARSE_BAD_CRC,  // a whole frame arrived with a wrong CRC. `frame.seq` may be wrong too
    SLOP_OTA_PARSE_BAD_LEN,  // the header gave len > SLOP_OTA_MAX_PAYLOAD. Hunting again
} slop_ota_parse_t;

typedef struct {
    uint8_t stage;   // internal: magic, header, payload, crc
    uint16_t got;    // bytes of the current stage
    uint8_t head[5]; // type, seq, len
    uint8_t crc[4];
    slop_ota_frame_t frame;
} slop_ota_parser_t;

// CRC-32 as zlib. Chain calls by passing the last result as `crc`. Start with 0.
uint32_t slop_ota_crc32(uint32_t crc, const uint8_t *buf, size_t len);

// Forget a partial frame and hunt for the next magic.
void slop_ota_parser_reset(slop_ota_parser_t *p);

// True while the parser holds part of a frame.
bool slop_ota_parser_busy(const slop_ota_parser_t *p);

// Feed one byte. After _FRAME or _BAD_CRC the parser hunts again; `p->frame` stays valid
// until the next byte.
slop_ota_parse_t slop_ota_parser_feed(slop_ota_parser_t *p, uint8_t byte);

// Little endian u32 at `b`.
uint32_t slop_ota_u32(const uint8_t *b);
