// SLOP network message, version 0 interface. See AGENTS.md, "ESP-NOW network".
// Change it only through an issue, and update AGENTS.md in the same pull request.
//
// The frame is generic. The node ids and message types of the system come from
// slop_system.h, so a new system replaces that table and keeps this file.
// To use another table, define SLOP_SYSTEM_HEADER as its header name, for example
// -DSLOP_SYSTEM_HEADER='"my_system.h"'. Include path order does not work: a quoted
// include finds the slop_system.h next to this file first.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef SLOP_SYSTEM_HEADER
#include SLOP_SYSTEM_HEADER
#else
#include "slop_system.h"
#endif

#define SLOP_MSG_VER  1  // protocol version
#define SLOP_MSG_SIZE 6  // bytes on the air

// SLOP_ID_<NODE>, SLOP_ID_BENCH and SLOP_MSG_<TYPE>.
#define SLOP_X_ID(c, id, name) SLOP_ID_##c = (id),
#define SLOP_X_TYPE(c, t, name) SLOP_MSG_##c = (t),
enum { SLOP_SYSTEM_NODES(SLOP_X_ID) SLOP_ID_BENCH = SLOP_SYSTEM_BENCH_ID };
enum { SLOP_SYSTEM_TYPES(SLOP_X_TYPE) };
#undef SLOP_X_ID
#undef SLOP_X_TYPE

// Every id fits in an array of SLOP_ID_COUNT, and 0 stays unused.
#define SLOP_X_CHECK(c, id, name)                                                  \
    _Static_assert((id) > 0 && (id) < SLOP_ID_COUNT && (id) != SLOP_ID_BENCH,     \
                   "node id " #c " must be 1..SLOP_ID_COUNT-1 and not the bench id");
SLOP_SYSTEM_NODES(SLOP_X_CHECK)
#undef SLOP_X_CHECK
_Static_assert(SLOP_ID_BENCH > 0 && SLOP_ID_BENCH < SLOP_ID_COUNT, "bench id out of range");
_Static_assert(SLOP_ID_COUNT <= 256, "ids are 8 bits");

typedef struct __attribute__((packed)) {
    uint8_t  ver;    // protocol version, now 1
    uint8_t  type;   // SLOP_MSG_*
    uint8_t  src;    // SLOP_ID_*
    uint8_t  seq;    // per-source counter, wraps at 255
    uint16_t value;  // LEVEL, SIM: permille 0..1000. PUMP_*: 0 off, 1 on. STATE: state id. HELLO: 0
} slop_msg_t;

_Static_assert(sizeof(slop_msg_t) == SLOP_MSG_SIZE, "slop_msg_t must be 6 bytes");
_Static_assert(offsetof(slop_msg_t, ver) == 0, "ver at byte 0");
_Static_assert(offsetof(slop_msg_t, type) == 1, "type at byte 1");
_Static_assert(offsetof(slop_msg_t, src) == 2, "src at byte 2");
_Static_assert(offsetof(slop_msg_t, seq) == 3, "seq at byte 3");
_Static_assert(offsetof(slop_msg_t, value) == 4, "value at bytes 4..5");

// Write m as the 6 bytes on the air. value is little endian on every host.
static inline void slop_msg_pack(const slop_msg_t *m, uint8_t out[SLOP_MSG_SIZE])
{
    out[0] = m->ver;
    out[1] = m->type;
    out[2] = m->src;
    out[3] = m->seq;
    out[4] = (uint8_t)(m->value & 0xff);
    out[5] = (uint8_t)(m->value >> 8);
}

// Read a received frame. False when the length or the version is wrong; m is then
// untouched. The type and src are not checked: the caller decides what it accepts.
static inline bool slop_msg_unpack(const uint8_t *buf, size_t len, slop_msg_t *m)
{
    if (buf == NULL || len != SLOP_MSG_SIZE || buf[0] != SLOP_MSG_VER) {
        return false;
    }
    m->ver = buf[0];
    m->type = buf[1];
    m->src = buf[2];
    m->seq = buf[3];
    m->value = (uint16_t)(buf[4] | (buf[5] << 8));
    return true;
}

// True for an id that runs node logic. The bench and unknown ids are not nodes.
static inline bool slop_id_is_node(uint8_t id)
{
#define SLOP_X_CASE(c, i, name) case (i):
    switch (id) {
    SLOP_SYSTEM_NODES(SLOP_X_CASE)
        return true;
    default:
        return false;
    }
#undef SLOP_X_CASE
}

// The node ids in slop_system.h order. Use it to loop over the nodes: ids need not be
// contiguous. *n gets the count.
static inline const uint8_t *slop_node_ids(size_t *n)
{
#define SLOP_X_ELEM(c, i, name) (i),
    static const uint8_t ids[] = { SLOP_SYSTEM_NODES(SLOP_X_ELEM) };
#undef SLOP_X_ELEM
    *n = sizeof ids / sizeof ids[0];
    return ids;
}

// "tank", "bench", ... or "unknown".
static inline const char *slop_id_name(uint8_t id)
{
#define SLOP_X_CASE(c, i, name) case (i): return name;
    switch (id) {
    SLOP_SYSTEM_NODES(SLOP_X_CASE)
    case SLOP_ID_BENCH: return "bench";
    default: return "unknown";
    }
#undef SLOP_X_CASE
}

// Id of a node or of the bench by name, or 0 when no id has that name.
static inline uint8_t slop_id_by_name(const char *name)
{
    if (name == NULL) {
        return 0;
    }
    for (unsigned id = 1; id < SLOP_ID_COUNT; id++) {
        const char *s = slop_id_name((uint8_t)id);
        const char *p = name;
        while (*s != '\0' && *s == *p) {
            s++;
            p++;
        }
        if (*s == '\0' && *p == '\0') {
            return (uint8_t)id;
        }
    }
    return 0;
}

// "LEVEL", "HELLO", ... or "UNKNOWN".
static inline const char *slop_type_name(uint8_t type)
{
#define SLOP_X_CASE(c, t, name) case (t): return name;
    switch (type) {
    SLOP_SYSTEM_TYPES(SLOP_X_CASE)
    default: return "UNKNOWN";
    }
#undef SLOP_X_CASE
}
