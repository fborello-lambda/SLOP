// Host test of the serial OTA frame parser (slop_ota_frame.c). Reads the frames of vectors.txt,
// the same ones the Rust tests in cli/src/ota.rs check, and feeds them with log text around
// them, a flipped bit and an oversized length.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "slop_ota_frame.h"

static int failures;

#define CHECK(cond)                                                     \
    do {                                                                \
        if (!(cond)) {                                                  \
            fprintf(stderr, "%s:%d: CHECK(%s)\n", __FILE__, __LINE__, #cond); \
            failures++;                                                 \
        }                                                               \
    } while (0)

static size_t vector(const char *path, const char *name, uint8_t *out, size_t cap)
{
    FILE *f = fopen(path, "r");
    if (f == NULL) {
        perror(path);
        exit(2);
    }
    static char line[4096];
    size_t n = 0;
    size_t name_len = strlen(name);
    while (fgets(line, sizeof(line), f) != NULL) {
        if (strncmp(line, name, name_len) != 0 || line[name_len] != ' ') {
            continue;
        }
        for (const char *h = line + name_len + 1; h[0] && h[1] && h[0] != '\n'; h += 2) {
            unsigned b;
            if (n == cap || sscanf(h, "%2x", &b) != 1) {
                break;
            }
            out[n++] = (uint8_t)b;
        }
        break;
    }
    fclose(f);
    if (n == 0) {
        fprintf(stderr, "no vector %s\n", name);
        exit(2);
    }
    return n;
}

// Feeds `len` bytes, returns the last result that was not MORE (or MORE).
static slop_ota_parse_t feed(slop_ota_parser_t *p, const uint8_t *b, size_t len)
{
    slop_ota_parse_t last = SLOP_OTA_PARSE_MORE;
    for (size_t i = 0; i < len; i++) {
        slop_ota_parse_t r = slop_ota_parser_feed(p, b[i]);
        if (r != SLOP_OTA_PARSE_MORE) {
            last = r;
        }
    }
    return last;
}

int main(int argc, char **argv)
{
    if (argc != 2) {
        fprintf(stderr, "usage: %s vectors.txt\n", argv[0]);
        return 2;
    }
    const char *path = argv[1];
    static slop_ota_parser_t p;
    uint8_t buf[256];

    CHECK(slop_ota_crc32(0, (const uint8_t *)"123456789", 9) == 0xcbf43926u);

    // DATA, seq 1, "SLOP", behind log text with a false start of the magic.
    size_t n = vector(path, "data", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    const char *log = "I (42) main: SOT SOTSO\r\n";
    CHECK(feed(&p, (const uint8_t *)log, strlen(log)) == SLOP_OTA_PARSE_MORE);
    CHECK(!slop_ota_parser_busy(&p));
    CHECK(feed(&p, buf, 3) == SLOP_OTA_PARSE_MORE);
    CHECK(slop_ota_parser_busy(&p));
    CHECK(feed(&p, buf + 3, n - 3) == SLOP_OTA_PARSE_FRAME);
    CHECK(!slop_ota_parser_busy(&p));
    CHECK(p.frame.type == SLOP_OTA_DATA);
    CHECK(p.frame.seq == 1);
    CHECK(p.frame.len == 4 && memcmp(p.frame.payload, "SLOP", 4) == 0);

    // The same frame twice in a row gives two frames.
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);

    // A flipped payload bit.
    buf[10] ^= 1;
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_BAD_CRC);
    buf[10] ^= 1;

    // BEGIN: size 4 and the SHA-256 of "SLOP".
    n = vector(path, "begin", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);
    CHECK(p.frame.type == SLOP_OTA_BEGIN && p.frame.seq == 0);
    CHECK(p.frame.len == SLOP_OTA_BEGIN_LEN);
    CHECK(slop_ota_u32(p.frame.payload) == 4);
    CHECK(p.frame.payload[4] == 0x44 && p.frame.payload[35] == 0x12);

    // END: no payload.
    n = vector(path, "end", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);
    CHECK(p.frame.type == SLOP_OTA_END && p.frame.seq == 2 && p.frame.len == 0);

    // A length above the limit is refused at the header, then a good frame still parses.
    const uint8_t big[] = {'S', 'O', 'T', 'A', SLOP_OTA_DATA, 1, 0, 0x01, 0x04};  // len 1025
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, big, sizeof(big)) == SLOP_OTA_PARSE_BAD_LEN);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);

    // The largest payload, 1024 bytes.
    static uint8_t large[2048];
    n = vector(path, "data_max", large, sizeof(large));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, large, n) == SLOP_OTA_PARSE_FRAME);
    CHECK(p.frame.seq == 3 && p.frame.len == SLOP_OTA_MAX_PAYLOAD);
    CHECK(p.frame.payload[0] == 0x00 && p.frame.payload[1023] == 0xff);

    // DATA with len 0 parses; the session refuses it.
    n = vector(path, "data_empty", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_FRAME);
    CHECK(p.frame.type == SLOP_OTA_DATA && p.frame.seq == 1 && p.frame.len == 0);

    // A header with len 1025 is refused at once, with the seq of the header.
    n = vector(path, "len_over", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_BAD_LEN);
    CHECK(p.frame.seq == 4);

    // A bad CRC: the reply carries the seq of the header.
    n = vector(path, "bad_crc", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_BAD_CRC);
    CHECK(p.frame.seq == 5);

    // A truncated frame takes the start of the next as its CRC; the one after parses.
    uint8_t good[64];
    size_t good_n = vector(path, "data", good, sizeof(good));
    n = vector(path, "truncated", buf, sizeof(buf));
    slop_ota_parser_reset(&p);
    CHECK(feed(&p, buf, n) == SLOP_OTA_PARSE_MORE);
    CHECK(feed(&p, good, good_n) == SLOP_OTA_PARSE_BAD_CRC);
    CHECK(p.frame.seq == 1);
    CHECK(feed(&p, good, good_n) == SLOP_OTA_PARSE_FRAME);
    CHECK(p.frame.seq == 1 && memcmp(p.frame.payload, "SLOP", 4) == 0);

    if (failures) {
        fprintf(stderr, "%d check(s) failed\n", failures);
        return 1;
    }
    printf("slop_ota frame parser: all checks pass\n");
    return 0;
}
