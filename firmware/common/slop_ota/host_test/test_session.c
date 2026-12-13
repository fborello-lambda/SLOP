// Host test of the serial OTA session (slop_ota_session.c) with a fake port: no flash, no
// ESP-IDF. Each case sends frames and checks the `@O` answer, the bytes written and the calls
// the port saw.
#include <stdio.h>
#include <string.h>

#include "slop_ota_session.h"

static int failures;

#define CHECK(cond)                                                     \
    do {                                                                \
        if (!(cond)) {                                                  \
            fprintf(stderr, "%s:%d: CHECK(%s)\n", __FILE__, __LINE__, #cond); \
            failures++;                                                 \
        }                                                               \
    } while (0)

#define SLOT_SIZE 4096

typedef struct {
    slop_ota_port_result_t begin_result;
    slop_ota_port_result_t end_result;
    uint8_t flash[SLOT_SIZE];
    uint32_t flash_len;
    int writes, begins, aborts, ends, boots;
    uint8_t digest[SLOP_OTA_SHA256_LEN];
    // The last answer.
    int replies;
    uint16_t seq;
    char err[16];
    char slot[16];
} fake_t;

static fake_t fk;

// A stand-in for SHA-256 that sees every byte and its position.
static void digest(const uint8_t *data, uint32_t len, uint8_t out[SLOP_OTA_SHA256_LEN])
{
    memset(out, 0, SLOP_OTA_SHA256_LEN);
    for (uint32_t i = 0; i < len; i++) {
        out[i % SLOP_OTA_SHA256_LEN] ^= (uint8_t)(data[i] + i);
    }
}

static bool f_next_slot(void *ctx, const char **label, uint32_t *size)
{
    (void)ctx;
    *label = "ota_1";
    *size = SLOT_SIZE;
    return true;
}

static slop_ota_port_result_t f_begin(void *ctx)
{
    (void)ctx;
    fk.begins++;
    fk.flash_len = 0;
    return fk.begin_result;
}

static slop_ota_port_result_t f_write(void *ctx, const uint8_t *data, uint16_t len)
{
    (void)ctx;
    fk.writes++;
    memcpy(fk.flash + fk.flash_len, data, len);
    fk.flash_len += len;
    return SLOP_OTA_PORT_OK;
}

static slop_ota_port_result_t f_end(void *ctx)
{
    (void)ctx;
    fk.ends++;
    return fk.end_result;
}

static void f_abort(void *ctx)
{
    (void)ctx;
    fk.aborts++;
}

static slop_ota_port_result_t f_set_boot(void *ctx)
{
    (void)ctx;
    fk.boots++;
    return SLOP_OTA_PORT_OK;
}

static void f_sha_start(void *ctx) { (void)ctx; }

static void f_sha_update(void *ctx, const uint8_t *data, uint16_t len)
{
    (void)ctx;
    (void)data;
    (void)len;
}

// Hashes what reached the flash, so a skipped or doubled write changes the digest.
static void f_sha_finish(void *ctx, uint8_t out[SLOP_OTA_SHA256_LEN])
{
    (void)ctx;
    digest(fk.flash, fk.flash_len, out);
}

static void f_reply(void *ctx, uint16_t seq, const char *err, const char *slot)
{
    (void)ctx;
    fk.replies++;
    fk.seq = seq;
    snprintf(fk.err, sizeof(fk.err), "%s", err ? err : "");
    snprintf(fk.slot, sizeof(fk.slot), "%s", slot ? slot : "");
}

static void f_note(void *ctx, const char *what)
{
    (void)ctx;
    (void)what;
}

static const slop_ota_port_t port = {
    .ctx = NULL,
    .next_slot = f_next_slot,
    .begin = f_begin,
    .write = f_write,
    .end = f_end,
    .abort = f_abort,
    .set_boot = f_set_boot,
    .sha_start = f_sha_start,
    .sha_update = f_sha_update,
    .sha_finish = f_sha_finish,
    .reply = f_reply,
    .note = f_note,
};

static slop_ota_session_t ses;
static int64_t now_us;
static uint8_t image[3000];

static void fresh(void)
{
    memset(&fk, 0, sizeof(fk));
    slop_ota_session_init(&ses);
    now_us = 0;
    for (size_t i = 0; i < sizeof(image); i++) {
        image[i] = (uint8_t)(i * 7 % 251);
    }
}

static slop_ota_action_t frame(uint8_t type, uint16_t seq, const uint8_t *payload, uint16_t len)
{
    static slop_ota_frame_t f;
    f.type = type;
    f.seq = seq;
    f.len = len;
    if (len > 0) {
        memcpy(f.payload, payload, len);
    }
    now_us += 1000;
    return slop_ota_session_frame(&ses, &port, &f, now_us);
}

static void begin(uint32_t size)
{
    uint8_t p[SLOP_OTA_BEGIN_LEN];
    p[0] = (uint8_t)size;
    p[1] = (uint8_t)(size >> 8);
    p[2] = (uint8_t)(size >> 16);
    p[3] = (uint8_t)(size >> 24);
    digest(image, size <= sizeof(image) ? size : 0, p + 4);
    frame(SLOP_OTA_BEGIN, 0, p, sizeof(p));
}

// DATA frame n (1-based) of the image, 1024 bytes each.
static void data(uint16_t n, uint32_t size)
{
    uint32_t at = (uint32_t)(n - 1) * SLOP_OTA_MAX_PAYLOAD;
    uint32_t len = size - at < SLOP_OTA_MAX_PAYLOAD ? size - at : SLOP_OTA_MAX_PAYLOAD;
    frame(SLOP_OTA_DATA, n, image + at, (uint16_t)len);
}

static bool answered(uint16_t seq, const char *err)
{
    return fk.seq == seq && strcmp(fk.err, err) == 0;
}

static void test_happy_path(void)
{
    fresh();
    begin(sizeof(image));
    CHECK(answered(0, "") && strcmp(fk.slot, "ota_1") == 0);
    data(1, sizeof(image));
    data(2, sizeof(image));
    data(3, sizeof(image));
    CHECK(answered(3, ""));
    CHECK(frame(SLOP_OTA_END, 4, NULL, 0) == SLOP_OTA_RESTART);
    CHECK(answered(4, "") && strcmp(fk.slot, "ota_1") == 0);
    CHECK(fk.flash_len == sizeof(image) && memcmp(fk.flash, image, sizeof(image)) == 0);
    CHECK(fk.ends == 1 && fk.boots == 1 && fk.aborts == 0);
    CHECK(!ses.active);
}

static void test_begin_twice_restarts(void)
{
    fresh();
    begin(sizeof(image));
    data(1, sizeof(image));
    begin(sizeof(image));
    CHECK(answered(0, ""));
    CHECK(fk.aborts == 1 && fk.begins == 2);
    CHECK(ses.next_seq == 1 && ses.written == 0);
    // seq 2 from the old transfer is now out of order.
    data(2, sizeof(image));
    CHECK(answered(2, "seq"));
}

static void test_begin_wrong_len(void)
{
    fresh();
    uint8_t p[10] = {0};
    frame(SLOP_OTA_BEGIN, 0, p, sizeof(p));
    CHECK(answered(0, "len"));
    CHECK(fk.begins == 0 && !ses.active);
}

static void test_data_before_begin(void)
{
    fresh();
    data(1, sizeof(image));
    CHECK(answered(1, "state"));
    CHECK(fk.writes == 0);
    frame(SLOP_OTA_END, 1, NULL, 0);
    CHECK(answered(1, "state"));
}

static void test_wrong_seq(void)
{
    fresh();
    begin(sizeof(image));
    data(2, sizeof(image));
    CHECK(answered(2, "seq"));
    CHECK(fk.writes == 0 && ses.active);
}

static void test_duplicate_data_acked_not_written(void)
{
    fresh();
    begin(sizeof(image));
    data(1, sizeof(image));
    data(1, sizeof(image));
    CHECK(answered(1, ""));
    CHECK(fk.writes == 1 && ses.written == SLOP_OTA_MAX_PAYLOAD);
    // seq 0 right after BEGIN is not a repeat of a DATA frame.
    frame(SLOP_OTA_DATA, 0, image, 4);
    CHECK(answered(0, "seq"));
}

static void test_len_zero(void)
{
    fresh();
    begin(sizeof(image));
    frame(SLOP_OTA_DATA, 1, NULL, 0);
    CHECK(answered(1, "size"));
    CHECK(fk.writes == 0);
}

static void test_overrun(void)
{
    fresh();
    begin(100);
    data(1, sizeof(image));  // 1024 bytes into a 100-byte image
    CHECK(answered(1, "size"));
    CHECK(fk.writes == 0);
}

static void test_short_end(void)
{
    fresh();
    begin(sizeof(image));
    data(1, sizeof(image));
    data(2, sizeof(image));
    CHECK(frame(SLOP_OTA_END, 3, NULL, 0) == SLOP_OTA_KEEP);
    CHECK(answered(3, "size"));
    CHECK(fk.aborts == 1 && fk.ends == 0 && fk.boots == 0 && !ses.active);
}

static void test_sha_mismatch(void)
{
    fresh();
    begin(sizeof(image));
    image[5] ^= 1;  // the image changes after its hash went into BEGIN
    data(1, sizeof(image));
    data(2, sizeof(image));
    data(3, sizeof(image));
    CHECK(frame(SLOP_OTA_END, 4, NULL, 0) == SLOP_OTA_KEEP);
    CHECK(answered(4, "sha256"));
    CHECK(fk.aborts == 1 && fk.ends == 0 && fk.boots == 0);
}

static void test_bad_image(void)
{
    fresh();
    fk.end_result = SLOP_OTA_PORT_BAD_IMAGE;
    begin(100);
    data(1, 100);
    CHECK(frame(SLOP_OTA_END, 2, NULL, 0) == SLOP_OTA_KEEP);
    CHECK(answered(2, "image"));
    CHECK(fk.ends == 1 && fk.boots == 0 && fk.aborts == 0 && !ses.active);
}

static void test_image_larger_than_slot(void)
{
    fresh();
    begin(SLOT_SIZE + 1);
    CHECK(answered(0, "size"));
    CHECK(fk.begins == 0 && !ses.active);
}

static void test_size_zero(void)
{
    fresh();
    begin(0);
    CHECK(answered(0, "size"));
    CHECK(fk.begins == 0 && !ses.active);
}

static void test_pending_verify(void)
{
    fresh();
    fk.begin_result = SLOP_OTA_PORT_PENDING_VERIFY;
    begin(100);
    CHECK(answered(0, "pending_verify"));
    CHECK(!ses.active);
    fk.begin_result = SLOP_OTA_PORT_FAIL;
    begin(100);
    CHECK(answered(0, "begin"));
}

static void test_idle_drop(void)
{
    fresh();
    begin(sizeof(image));
    data(1, sizeof(image));
    CHECK(!slop_ota_session_idle(&ses, &port, now_us + SLOP_OTA_SESSION_IDLE_US));
    CHECK(ses.active);
    CHECK(slop_ota_session_idle(&ses, &port, now_us + SLOP_OTA_SESSION_IDLE_US + 1));
    CHECK(!ses.active && fk.aborts == 1);
    data(2, sizeof(image));
    CHECK(answered(2, "state"));
    // Nothing to drop when no transfer runs.
    CHECK(!slop_ota_session_idle(&ses, &port, now_us + 2 * SLOP_OTA_SESSION_IDLE_US));
}

static void test_abort_and_unknown_type(void)
{
    fresh();
    begin(sizeof(image));
    frame(SLOP_OTA_ABORT, 0, NULL, 0);
    CHECK(answered(0, "") && fk.aborts == 1 && !ses.active);
    frame(9, 7, NULL, 0);
    CHECK(answered(7, "type"));
}

static void test_refused_frames(void)
{
    fresh();
    slop_ota_session_refused(&port, SLOP_OTA_PARSE_BAD_CRC, 5);
    CHECK(answered(5, "crc"));
    slop_ota_session_refused(&port, SLOP_OTA_PARSE_BAD_LEN, 4);
    CHECK(answered(4, "len"));
}

int main(void)
{
    test_happy_path();
    test_begin_twice_restarts();
    test_begin_wrong_len();
    test_data_before_begin();
    test_wrong_seq();
    test_duplicate_data_acked_not_written();
    test_len_zero();
    test_overrun();
    test_short_end();
    test_sha_mismatch();
    test_bad_image();
    test_image_larger_than_slot();
    test_size_zero();
    test_pending_verify();
    test_idle_drop();
    test_abort_and_unknown_type();
    test_refused_frames();
    if (failures) {
        fprintf(stderr, "%d check(s) failed\n", failures);
        return 1;
    }
    printf("slop_ota session: all checks pass\n");
    return 0;
}
