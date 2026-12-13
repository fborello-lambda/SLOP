// Bench fault state and the delay queue (issue 26). Faults live only in firmware/bench
// (AGENTS.md rule 4). Plain C with no RTOS calls, so the host test builds it; the hub
// guards a faults_t with its state mutex.
//
// Every fault is deterministic, so a LARP run can replay it against a trace:
// - node_down:  every frame from the node is dropped, and every network frame to it.
// - drop:       every matching frame is dropped.
// - delay:      every matching frame is held FAULT_DELAY_MS, then sent.
// - reorder:    hold one matching frame and send it right after the next matching frame to
//               the same destination. A held frame goes out after FAULT_REORDER_MAX_HOLD_MS
//               anyway, or when the fault goes off.
// - dup:        every matching frame is sent twice.
// - stuck_pump: the pump relay keeps its state: it stops following PUMP_CMD and its timeout.
//               Not a network fault.
// - power:      the node's 5 V feed relay (relays.h) is on, so the node has no power.
//               Needs node tank or cistern. main.c drives the relay and sets the mask
//               only when the relay write worked.
//
// A network fault has an optional node. With a node it matches frames from or to that
// node; without one it matches every node. SIM never goes through the faults: it stands
// for the physical world. The delay and reorder times match quint/tank_pump/network.qnt.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "slop_msg.h"

#define FAULT_DELAY_MS            500
#define FAULT_REORDER_MAX_HOLD_MS 2000
// Frames the delay fault can hold at once. A frame that finds the queue full is dropped
// (its `act` says drop) and counted in hold_queue_t.full.
#define FAULT_HOLD_LEN            16

typedef enum {
    FAULT_NODE_DOWN = 0,
    FAULT_STUCK_PUMP,
    FAULT_DROP,
    FAULT_DELAY,
    FAULT_DUP,
    FAULT_REORDER,
    FAULT_POWER,
    FAULT_KIND_COUNT,
} fault_kind_t;

// Network action for one frame. Its name is the `act` of the frame's `@L msg` line.
typedef enum {
    NET_FWD = 0,
    NET_DROP,
    NET_DELAY,
    NET_DUP,
    NET_REORDER,
} net_act_t;

// Bit of node id n in a node mask.
#define FAULT_NODE_BIT(n) ((uint32_t)1u << (n))

typedef struct {
    uint32_t mask[FAULT_KIND_COUNT];
} faults_t;

_Static_assert(SLOP_ID_COUNT <= 32, "node masks are 32 bits");

// Mask with every node id of slop_system.h.
uint32_t faults_all_nodes(void);

// "node_down" -> FAULT_NODE_DOWN. False for an unknown name.
bool fault_kind_parse(const char *name, fault_kind_t *out);
const char *fault_kind_name(fault_kind_t k);
const char *net_act_name(net_act_t a);

void faults_init(faults_t *f);

// Check and apply one `@C fault`. node is NULL when the command has none.
// Rules: node_down needs a node; stuck_pump takes none; drop/delay/dup/reorder take an
// optional node (none = every node); power needs a node with a feed relay (tank, cistern).
// The node must be a node of the system, not the bench. Returns false and leaves f unchanged on a bad command.
bool faults_apply_cmd(faults_t *f, const char *kind, const char *node, bool on,
                      fault_kind_t *out_kind);

// Feed relay channel of node id (POWER_RELAY_* in relays.h), or 0 when it has none.
int faults_power_relay(uint8_t id);
// Relay mask (bit ch-1) of the feed relays the power fault holds on.
uint8_t faults_power_relays(const faults_t *f);
// `@C clear`: every fault off, except the power fault of the nodes in power_kept (their
// feed relay could not be switched back, so they still have no power).
void faults_clear(faults_t *f, uint32_t power_kept);

void faults_set(faults_t *f, fault_kind_t k, uint32_t node_mask, bool on);
uint32_t faults_mask(const faults_t *f, fault_kind_t k);
bool faults_stuck_pump(const faults_t *f);

// Network action for a frame from src to dst (node ids or SLOP_ID_BENCH).
// Precedence when several faults match: node_down, drop, delay, reorder, dup.
net_act_t faults_net_act(const faults_t *f, uint8_t src, uint8_t dst);

// Fixed-size queue of frames held by the delay fault.
typedef struct {
    bool used;
    int64_t due_us;
    uint8_t dst;
    slop_msg_t msg;
} held_t;

typedef struct {
    held_t slot[FAULT_HOLD_LEN];
    uint32_t full;  // frames dropped because every slot was in use
} hold_queue_t;

void hold_init(hold_queue_t *q);
// Hold m for dst until due_us. False (and q->full++) when the queue is full.
bool hold_push(hold_queue_t *q, uint8_t dst, const slop_msg_t *m, int64_t due_us);
// Take the frame with the earliest due time <= now. False when none is due.
bool hold_pop_due(hold_queue_t *q, int64_t now, uint8_t *dst, slop_msg_t *out);
// Earliest due time, or INT64_MAX when empty.
int64_t hold_next_due(const hold_queue_t *q);
