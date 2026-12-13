#include "slop_ota_frame.h"

#include <string.h>

enum { STAGE_MAGIC, STAGE_HEAD, STAGE_PAYLOAD, STAGE_CRC };

uint32_t slop_ota_crc32(uint32_t crc, const uint8_t *buf, size_t len)
{
    crc = ~crc;
    for (size_t i = 0; i < len; i++) {
        crc ^= buf[i];
        for (int k = 0; k < 8; k++) {
            crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
        }
    }
    return ~crc;
}

uint32_t slop_ota_u32(const uint8_t *b)
{
    return (uint32_t)b[0] | (uint32_t)b[1] << 8 | (uint32_t)b[2] << 16 | (uint32_t)b[3] << 24;
}

void slop_ota_parser_reset(slop_ota_parser_t *p)
{
    p->stage = STAGE_MAGIC;
    p->got = 0;
}

bool slop_ota_parser_busy(const slop_ota_parser_t *p)
{
    return p->stage != STAGE_MAGIC || p->got > 0;
}

// The magic "SOTA" has no repeated prefix, so after a mismatch the only restart point is
// the byte itself being the first magic byte.
static void hunt(slop_ota_parser_t *p, uint8_t byte)
{
    if (byte == (uint8_t)SLOP_OTA_MAGIC[p->got]) {
        p->got++;
    } else {
        p->got = byte == (uint8_t)SLOP_OTA_MAGIC[0] ? 1 : 0;
    }
    if (p->got == SLOP_OTA_MAGIC_LEN) {
        p->stage = STAGE_HEAD;
        p->got = 0;
    }
}

static slop_ota_parse_t finish(slop_ota_parser_t *p)
{
    slop_ota_frame_t *f = &p->frame;
    uint32_t crc = slop_ota_crc32(0, p->head, sizeof(p->head));
    crc = slop_ota_crc32(crc, f->payload, f->len);
    slop_ota_parser_reset(p);
    return crc == slop_ota_u32(p->crc) ? SLOP_OTA_PARSE_FRAME : SLOP_OTA_PARSE_BAD_CRC;
}

slop_ota_parse_t slop_ota_parser_feed(slop_ota_parser_t *p, uint8_t byte)
{
    slop_ota_frame_t *f = &p->frame;
    switch (p->stage) {
    case STAGE_MAGIC:
        hunt(p, byte);
        return SLOP_OTA_PARSE_MORE;
    case STAGE_HEAD:
        p->head[p->got++] = byte;
        if (p->got < sizeof(p->head)) {
            return SLOP_OTA_PARSE_MORE;
        }
        f->type = p->head[0];
        f->seq = (uint16_t)(p->head[1] | p->head[2] << 8);
        f->len = (uint16_t)(p->head[3] | p->head[4] << 8);
        p->got = 0;
        if (f->len > SLOP_OTA_MAX_PAYLOAD) {
            slop_ota_parser_reset(p);
            return SLOP_OTA_PARSE_BAD_LEN;
        }
        p->stage = f->len > 0 ? STAGE_PAYLOAD : STAGE_CRC;
        return SLOP_OTA_PARSE_MORE;
    case STAGE_PAYLOAD:
        f->payload[p->got++] = byte;
        if (p->got == f->len) {
            p->stage = STAGE_CRC;
            p->got = 0;
        }
        return SLOP_OTA_PARSE_MORE;
    default:  // STAGE_CRC
        p->crc[p->got++] = byte;
        if (p->got < sizeof(p->crc)) {
            return SLOP_OTA_PARSE_MORE;
        }
        return finish(p);
    }
}
