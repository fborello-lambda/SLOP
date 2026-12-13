#include "faults.h"

#include <string.h>

#include "relays.h"

static const char *const s_kind_names[FAULT_KIND_COUNT] = {
    [FAULT_NODE_DOWN] = "node_down", [FAULT_STUCK_PUMP] = "stuck_pump",
    [FAULT_DROP] = "drop",           [FAULT_DELAY] = "delay",
    [FAULT_DUP] = "dup",             [FAULT_REORDER] = "reorder",
    [FAULT_POWER] = "power",
};

uint32_t faults_all_nodes(void)
{
    size_t n = 0;
    const uint8_t *ids = slop_node_ids(&n);
    uint32_t m = 0;
    for (size_t i = 0; i < n; i++) {
        m |= FAULT_NODE_BIT(ids[i]);
    }
    return m;
}

bool fault_kind_parse(const char *name, fault_kind_t *out)
{
    if (name == NULL) {
        return false;
    }
    for (int k = 0; k < FAULT_KIND_COUNT; k++) {
        if (strcmp(name, s_kind_names[k]) == 0) {
            *out = (fault_kind_t)k;
            return true;
        }
    }
    return false;
}

const char *fault_kind_name(fault_kind_t k)
{
    return k < FAULT_KIND_COUNT ? s_kind_names[k] : "unknown";
}

const char *net_act_name(net_act_t a)
{
    switch (a) {
    case NET_FWD: return "fwd";
    case NET_DELAY: return "delay";
    case NET_DUP: return "dup";
    case NET_REORDER: return "reorder";
    case NET_DROP:
    default: return "drop";
    }
}

void faults_init(faults_t *f)
{
    memset(f, 0, sizeof(*f));
}

void faults_set(faults_t *f, fault_kind_t k, uint32_t node_mask, bool on)
{
    if (k >= FAULT_KIND_COUNT) {
        return;
    }
    uint32_t all = faults_all_nodes();
    if (k == FAULT_STUCK_PUMP) {
        node_mask = all;
    }
    node_mask &= all;
    f->mask[k] = on ? (f->mask[k] | node_mask) : (f->mask[k] & ~node_mask);
}

bool faults_apply_cmd(faults_t *f, const char *kind, const char *node, bool on,
                      fault_kind_t *out_kind)
{
    fault_kind_t k;
    if (!fault_kind_parse(kind, &k)) {
        return false;
    }
    uint32_t mask = faults_all_nodes();
    if (node != NULL) {
        uint8_t id = slop_id_by_name(node);
        if (k == FAULT_STUCK_PUMP || !slop_id_is_node(id)) {
            return false;
        }
        if (k == FAULT_POWER && faults_power_relay(id) == 0) {
            return false;
        }
        mask = FAULT_NODE_BIT(id);
    } else if (k == FAULT_NODE_DOWN || k == FAULT_POWER) {
        return false;
    }
    faults_set(f, k, mask, on);
    if (out_kind != NULL) {
        *out_kind = k;
    }
    return true;
}

int faults_power_relay(uint8_t id)
{
    switch (id) {
    case SLOP_ID_TANK: return POWER_RELAY_TANK;
    case SLOP_ID_CISTERN: return POWER_RELAY_CISTERN;
    default: return 0;
    }
}

uint8_t faults_power_relays(const faults_t *f)
{
    uint8_t relays = 0;
    for (uint8_t id = 0; id < 32; id++) {
        int ch = faults_power_relay(id);
        if (ch != 0 && (f->mask[FAULT_POWER] & FAULT_NODE_BIT(id)) != 0) {
            relays |= (uint8_t)(1u << (ch - 1));
        }
    }
    return relays;
}

void faults_clear(faults_t *f, uint32_t power_kept)
{
    uint32_t kept = f->mask[FAULT_POWER] & power_kept;
    faults_init(f);
    f->mask[FAULT_POWER] = kept;
}

uint32_t faults_mask(const faults_t *f, fault_kind_t k)
{
    return k < FAULT_KIND_COUNT ? f->mask[k] : 0;
}

bool faults_stuck_pump(const faults_t *f)
{
    return f->mask[FAULT_STUCK_PUMP] != 0;
}

net_act_t faults_net_act(const faults_t *f, uint8_t src, uint8_t dst)
{
    // The bench id is not in any mask, so it never matches by itself.
    uint32_t ends = (src < 32 ? FAULT_NODE_BIT(src) : 0) | (dst < 32 ? FAULT_NODE_BIT(dst) : 0);
    ends &= faults_all_nodes();
    if ((f->mask[FAULT_NODE_DOWN] | f->mask[FAULT_DROP]) & ends) {
        return NET_DROP;
    }
    if (f->mask[FAULT_DELAY] & ends) {
        return NET_DELAY;
    }
    if (f->mask[FAULT_REORDER] & ends) {
        return NET_REORDER;
    }
    if (f->mask[FAULT_DUP] & ends) {
        return NET_DUP;
    }
    return NET_FWD;
}

void hold_init(hold_queue_t *q)
{
    memset(q, 0, sizeof(*q));
}

bool hold_push(hold_queue_t *q, uint8_t dst, const slop_msg_t *m, int64_t due_us)
{
    for (int i = 0; i < FAULT_HOLD_LEN; i++) {
        if (!q->slot[i].used) {
            q->slot[i] = (held_t){.used = true, .due_us = due_us, .dst = dst, .msg = *m};
            return true;
        }
    }
    q->full++;
    return false;
}

bool hold_pop_due(hold_queue_t *q, int64_t now, uint8_t *dst, slop_msg_t *out)
{
    int best = -1;
    for (int i = 0; i < FAULT_HOLD_LEN; i++) {
        const held_t *h = &q->slot[i];
        if (h->used && h->due_us <= now && (best < 0 || h->due_us < q->slot[best].due_us)) {
            best = i;
        }
    }
    if (best < 0) {
        return false;
    }
    q->slot[best].used = false;
    *dst = q->slot[best].dst;
    *out = q->slot[best].msg;
    return true;
}

int64_t hold_next_due(const hold_queue_t *q)
{
    int64_t next = INT64_MAX;
    for (int i = 0; i < FAULT_HOLD_LEN; i++) {
        if (q->slot[i].used && q->slot[i].due_us < next) {
            next = q->slot[i].due_us;
        }
    }
    return next;
}
