// Host test for the slop_msg_t layout and the seq tracker. Builds with cc only.
// The bytes below are the ESP-NOW table in AGENTS.md: ver, type, src, seq, value (LE).
#include <stdio.h>
#include <string.h>

#include "slop_msg.h"
#include "slop_seq.h"

static int failures;

#define CHECK(cond)                                                       \
    do {                                                                  \
        if (!(cond)) {                                                    \
            fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                   \
        }                                                                 \
    } while (0)

static void test_layout(void)
{
    // LEVEL from the tank, seq 7, 420 permille: 0x01a4 on the air as a4 01.
    slop_msg_t m = { .ver = SLOP_MSG_VER, .type = SLOP_MSG_LEVEL, .src = SLOP_ID_TANK,
                     .seq = 7, .value = 420 };
    const uint8_t want[SLOP_MSG_SIZE] = { 1, 1, 1, 7, 0xa4, 0x01 };
    uint8_t got[SLOP_MSG_SIZE];

    CHECK(sizeof(slop_msg_t) == 6);
    slop_msg_pack(&m, got);
    CHECK(memcmp(got, want, sizeof want) == 0);

    // The packed struct has the same bytes on a little endian host, as the boards are.
    uint16_t probe = 1;
    if (*(uint8_t *)&probe == 1) {
        CHECK(memcmp(&m, want, sizeof want) == 0);
    }

    // Round trip of the largest value.
    slop_msg_t back;
    m.value = 0xbeef;
    slop_msg_pack(&m, got);
    CHECK(got[4] == 0xef && got[5] == 0xbe);
    CHECK(slop_msg_unpack(got, sizeof got, &back));
    CHECK(back.ver == 1 && back.type == SLOP_MSG_LEVEL && back.src == SLOP_ID_TANK);
    CHECK(back.seq == 7 && back.value == 0xbeef);
}

static void test_unpack_rejects(void)
{
    const uint8_t ok[SLOP_MSG_SIZE] = { 1, 4, 4, 0, 0, 0 };
    const uint8_t bad_ver[SLOP_MSG_SIZE] = { 2, 4, 4, 0, 0, 0 };
    slop_msg_t m = { 0 };

    CHECK(slop_msg_unpack(ok, sizeof ok, &m) && m.type == SLOP_MSG_HELLO);
    m.seq = 99;
    CHECK(!slop_msg_unpack(bad_ver, sizeof bad_ver, &m));
    CHECK(!slop_msg_unpack(ok, 5, &m));
    CHECK(!slop_msg_unpack(ok, 7, &m));
    CHECK(!slop_msg_unpack(NULL, 6, &m));
    CHECK(m.seq == 99);  // untouched on a refusal
}

static void test_ids_and_names(void)
{
    // Ids and types from the table in AGENTS.md.
    CHECK(SLOP_ID_TANK == 1 && SLOP_ID_CISTERN == 2 && SLOP_ID_CONTROLLER == 3);
    CHECK(SLOP_ID_BENCH == 4);
    CHECK(SLOP_MSG_LEVEL == 1 && SLOP_MSG_PUMP_CMD == 2 && SLOP_MSG_PUMP_STATE == 3);
    CHECK(SLOP_MSG_HELLO == 4 && SLOP_MSG_STATE == 5 && SLOP_MSG_SIM == 6);

    CHECK(strcmp(slop_id_name(SLOP_ID_CISTERN), "cistern") == 0);
    CHECK(strcmp(slop_id_name(SLOP_ID_BENCH), "bench") == 0);
    CHECK(strcmp(slop_id_name(0), "unknown") == 0);
    CHECK(strcmp(slop_id_name(200), "unknown") == 0);
    CHECK(strcmp(slop_type_name(SLOP_MSG_PUMP_STATE), "PUMP_STATE") == 0);
    CHECK(strcmp(slop_type_name(0), "UNKNOWN") == 0);

    CHECK(slop_id_by_name("controller") == SLOP_ID_CONTROLLER);
    CHECK(slop_id_by_name("bench") == SLOP_ID_BENCH);
    CHECK(slop_id_by_name("tan") == 0);
    CHECK(slop_id_by_name("tanks") == 0);
    CHECK(slop_id_by_name(NULL) == 0);

    CHECK(slop_id_is_node(SLOP_ID_TANK) && slop_id_is_node(SLOP_ID_CONTROLLER));
    CHECK(!slop_id_is_node(SLOP_ID_BENCH) && !slop_id_is_node(0) && !slop_id_is_node(9));

    size_t n = 0;
    const uint8_t *ids = slop_node_ids(&n);
    CHECK(n == 3 && ids[0] == SLOP_ID_TANK && ids[2] == SLOP_ID_CONTROLLER);
}

static void test_seq(void)
{
    slop_seq_t t = { 0 };

    CHECK(slop_seq_track(&t, 10) == 0);  // first frame: no gap
    CHECK(slop_seq_track(&t, 11) == 0);  // next frame
    CHECK(slop_seq_track(&t, 14) == 2);  // 12 and 13 lost
    CHECK(t.gaps == 2 && t.dup == 0);

    CHECK(slop_seq_is_dup(&t, 14));
    CHECK(slop_seq_track(&t, 14) == 0);  // same seq again: dup
    CHECK(slop_seq_track(&t, 12) == 0);  // step back: dup
    CHECK(t.dup == 2 && t.last == 14 && t.gaps == 2);

    // Wrap: 255 then 0 is the next frame.
    slop_seq_reset(&t);
    CHECK(slop_seq_track(&t, 255) == 0);
    CHECK(slop_seq_next(&t) == 0);
    CHECK(slop_seq_track(&t, 0) == 0);
    CHECK(t.last == 0 && t.gaps == 2);

    // The boundary: a gap of 127 is loss, a gap of 128 is a duplicate.
    slop_seq_reset(&t);
    slop_seq_track(&t, 0);
    CHECK(!slop_seq_is_dup(&t, 128));
    CHECK(slop_seq_track(&t, 128) == 127);
    CHECK(t.gaps == 2 + 127);
    CHECK(slop_seq_is_dup(&t, 1));       // gap (1 - 128 - 1) mod 256 = 128
    CHECK(slop_seq_track(&t, 1) == 0);
    CHECK(t.dup == 3 && t.last == 128);

    // After a reset the new start of the counter is neither loss nor dup.
    slop_seq_reset(&t);
    CHECK(!slop_seq_is_dup(&t, 5));
    CHECK(slop_seq_track(&t, 5) == 0);
    CHECK(t.gaps == 129 && t.dup == 3 && t.rx == 11);
}

int main(void)
{
    test_layout();
    test_unpack_rejects();
    test_ids_and_names();
    test_seq();
    if (failures) {
        fprintf(stderr, "slop_msg host test: %d failure(s)\n", failures);
        return 1;
    }
    printf("slop_msg host test: ok\n");
    return 0;
}
