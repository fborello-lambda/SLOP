// Bench: ESP-NOW hub, `@L` log, `@C` commands, plant simulation and relays 1 to 8.
// Every relay is OFF before anything else starts: the pump is off and every node has
// power. Relay 3 follows the plant pump; relays 1 and 2 follow only the power fault.
#include <inttypes.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "slop_boot.h"
#include "slop_espnow.h"
#include "slop_msg.h"
#include "slop_seq.h"
#include "bench_proto.h"
#include "cmd.h"
#include "faults.h"
#include "relays.h"
#include "sim.h"

static const char *TAG = "bench";

#define HELLO_PERIOD_US      (1000 * 1000)
#define STATS_PERIOD_US      (10 * 1000 * 1000)
#define TICK_US              (100 * 1000)
#define PUMP_STATE_PERIOD_US (1000 * 1000)
#define PENDING_LEN          32
#define REBIND_SILENCE_US    (10 * 1000 * 1000)
#define HEALTHY_AFTER_US     (5 * 1000 * 1000)

typedef struct {
    bool known;
    uint8_t mac[6];
    int64_t last_heard_us;
    uint32_t refused;
    slop_seq_t seq;
} peer_t;

typedef enum {
    PEND_HELLO,
    PEND_FWD,
    PEND_OTHER,
} pend_kind_t;

typedef struct {
    pend_kind_t kind;
    int64_t rx_us;
    uint8_t mac[6];
} pending_t;

// The frame the reorder fault holds for one destination.
typedef struct {
    bool used;
    int64_t since_us;
    uint8_t src;
    slop_msg_t msg;
} reorder_slot_t;

static peer_t s_peer[SLOP_ID_COUNT];
static pending_t s_pending[PENDING_LEN];
static unsigned s_pend_head, s_pend_count;

static uint8_t s_seq;
static uint32_t s_fwd_ok, s_send_fail, s_tx_mismatch, s_pending_full;
static int64_t s_delay_min = INT64_MAX, s_delay_max, s_delay_sum;
static bool s_hello_ok;
static bool s_bcast_added;

static SemaphoreHandle_t s_state_mu;
static bool s_cmd_msg;
static bool s_cmd_on;
static bool s_pump_on;
static bool s_pump_state_sent;
static bool s_pump_state_any;

// Written by the cmd task, read by the hub task: guarded by s_state_mu.
static faults_t s_faults;
// Hub task only.
static hold_queue_t s_hold;
static reorder_slot_t s_reorder[SLOP_ID_COUNT];  // indexed by destination id

static void state_lock(void)
{
    if (s_state_mu != NULL) {
        xSemaphoreTake(s_state_mu, portMAX_DELAY);
    }
}

static void state_unlock(void)
{
    if (s_state_mu != NULL) {
        xSemaphoreGive(s_state_mu);
    }
}

static void pending_push(pend_kind_t kind, int64_t rx_us, const uint8_t mac[6])
{
    if (s_pend_count == PENDING_LEN) {
        s_pending_full++;
        return;
    }
    pending_t *p = &s_pending[(s_pend_head + s_pend_count) % PENDING_LEN];
    p->kind = kind;
    p->rx_us = rx_us;
    memcpy(p->mac, mac, 6);
    s_pend_count++;
}

static void on_tx_done(const slop_evt_t *e)
{
    unsigned i = 0;
    while (i < s_pend_count &&
           memcmp(s_pending[(s_pend_head + i) % PENDING_LEN].mac, e->mac, 6) != 0) {
        i++;
    }
    if (i == s_pend_count) {
        s_tx_mismatch++;
        return;
    }
    pending_t p = s_pending[(s_pend_head + i) % PENDING_LEN];
    s_tx_mismatch += i;
    s_pend_head = (s_pend_head + i + 1) % PENDING_LEN;
    s_pend_count -= i + 1;
    if (!e->ok) {
        s_send_fail++;
        return;
    }
    if (p.kind == PEND_HELLO) {
        s_hello_ok = true;
        return;
    }
    if (p.kind != PEND_FWD) {
        return;
    }
    int64_t d = e->t_us - p.rx_us;
    s_fwd_ok++;
    s_delay_sum += d;
    if (d < s_delay_min) s_delay_min = d;
    if (d > s_delay_max) s_delay_max = d;
}

static void send_hello(void)
{
    if (!slop_espnow_ready() || !s_bcast_added) {
        return;
    }
    slop_msg_t m = {
        .ver = SLOP_MSG_VER,
        .type = SLOP_MSG_HELLO,
        .src = SLOP_ID_BENCH,
        .seq = s_seq++,
        .value = 0,
    };
    if (slop_espnow_send(SLOP_BROADCAST_MAC, &m) == ESP_OK) {
        pending_push(PEND_HELLO, 0, SLOP_BROADCAST_MAC);
    } else {
        s_send_fail++;
    }
}

static bool mac_in_use(uint8_t except_id, const uint8_t mac[6])
{
    size_t count = 0;
    const uint8_t *ids = slop_node_ids(&count);
    for (size_t i = 0; i < count; i++) {
        uint8_t id = ids[i];
        if (id != except_id && s_peer[id].known && memcmp(s_peer[id].mac, mac, 6) == 0) {
            return true;
        }
    }
    return false;
}

// First sender wins; rebind needs > 10 s of silence from the bound MAC.
static void learn(uint8_t id, const uint8_t mac[6], int64_t t_us, int8_t rssi)
{
    peer_t *p = &s_peer[id];
    char buf[18];
    if (p->known && memcmp(p->mac, mac, 6) == 0) {
        return;
    }
    if (p->known && t_us - p->last_heard_us <= REBIND_SILENCE_US) {
        if (p->refused++ == 0) {
            ESP_LOGW(TAG, "%s is bound, HELLO from %s ignored", slop_id_name(id),
                     slop_mac_str(mac, buf));
        }
        return;
    }
    if (p->known) {
        if (!mac_in_use(id, p->mac)) {
            slop_espnow_del_peer(p->mac);
        }
        p->known = false;
    }
    if (slop_espnow_add_peer(mac) != ESP_OK) {
        ESP_LOGE(TAG, "add peer %s failed", slop_mac_str(mac, buf));
        return;
    }
    memcpy(p->mac, mac, 6);
    p->known = true;
    p->last_heard_us = t_us;
    slop_seq_reset(&p->seq);
    ESP_LOGI(TAG, "learned %s MAC %s rssi %d", slop_id_name(id), slop_mac_str(mac, buf), rssi);
}

static void track_seq(peer_t *p, const slop_msg_t *m)
{
    if (m->type == SLOP_MSG_HELLO && m->seq == 0 && p->seq.have && slop_seq_next(&p->seq) != 0) {
        slop_seq_reset(&p->seq);
    }
    slop_seq_track(&p->seq, m->seq);
}

static void print_msg(int64_t t_us, const slop_msg_t *m, const char *dst, const char *act)
{
    char line[192];
    if (bench_fmt_msg(line, sizeof(line), t_us / 1000, slop_id_name(m->src), dst,
                      slop_type_name(m->type), m->seq, m->value, act) >= 0) {
        printf("%s\n", line);
    }
}

static void apply_pump_cmd(const slop_msg_t *m)
{
    if (m->value > 1) {
        ESP_LOGW(TAG, "PUMP_CMD value %u ignored, not 0 or 1", m->value);
        return;
    }
    state_lock();
    s_cmd_msg = true;
    s_cmd_on = (m->value == 1);
    state_unlock();
}

static bool deliver(uint8_t dst_id, const slop_msg_t *m, pend_kind_t kind, int64_t rx_us)
{
    if (dst_id == SLOP_ID_BENCH) {
        if (m->type == SLOP_MSG_PUMP_CMD) {
            apply_pump_cmd(m);
        }
        return true;
    }
    peer_t *dst = &s_peer[dst_id];
    if (!dst->known || !slop_espnow_ready()) {
        return false;
    }
    if (slop_espnow_send(dst->mac, m) != ESP_OK) {
        s_send_fail++;
        return false;
    }
    pending_push(kind, rx_us, dst->mac);
    return true;
}

static net_act_t net_act(uint8_t src, uint8_t dst_id)
{
    state_lock();
    net_act_t a = faults_net_act(&s_faults, src, dst_id);
    state_unlock();
    return a;
}

// Route one frame through the network faults. Returns the `act` for its `@L` line.
// rx_us is the receive time of a node frame, or -1 for a frame the bench made.
static const char *route(uint8_t src, uint8_t dst_id, const slop_msg_t *m, int64_t rx_us)
{
    if (dst_id != SLOP_ID_BENCH && !s_peer[dst_id].known) {
        return "drop";
    }
    int64_t now = rx_us >= 0 ? rx_us : esp_timer_get_time();
    pend_kind_t kind = rx_us >= 0 ? PEND_FWD : PEND_OTHER;
    switch (net_act(src, dst_id)) {
    case NET_FWD:
        return deliver(dst_id, m, kind, rx_us) ? "fwd" : "drop";
    case NET_DELAY:
        // A full queue drops the frame; hold_queue_t.full counts it for the stats line.
        return hold_push(&s_hold, dst_id, m, now + FAULT_DELAY_MS * 1000LL) ? "delay" : "drop";
    case NET_DUP:
        if (!deliver(dst_id, m, PEND_OTHER, -1)) {
            return "drop";
        }
        deliver(dst_id, m, PEND_OTHER, -1);
        return "dup";
    case NET_REORDER: {
        reorder_slot_t *r = &s_reorder[dst_id];
        if (!r->used) {
            *r = (reorder_slot_t){.used = true, .since_us = now, .src = src, .msg = *m};
            return "reorder";
        }
        // This frame overtakes the held one.
        bool ok = deliver(dst_id, m, PEND_OTHER, -1);
        r->used = false;
        deliver(dst_id, &r->msg, PEND_OTHER, -1);
        return ok ? "fwd" : "drop";
    }
    case NET_DROP:
    default:
        return "drop";
    }
}

// Send delayed frames that are due, and reordered frames whose fault went off or that
// waited FAULT_REORDER_MAX_HOLD_MS. Returns the next due time, or INT64_MAX.
static int64_t release_held(int64_t now)
{
    uint8_t dst;
    slop_msg_t m;
    while (hold_pop_due(&s_hold, now, &dst, &m)) {
        deliver(dst, &m, PEND_OTHER, -1);
    }
    int64_t next = hold_next_due(&s_hold);
    for (int id = 0; id < SLOP_ID_COUNT; id++) {
        reorder_slot_t *r = &s_reorder[id];
        if (!r->used) {
            continue;
        }
        int64_t due = r->since_us + FAULT_REORDER_MAX_HOLD_MS * 1000LL;
        if (net_act(r->src, (uint8_t)id) != NET_REORDER || now >= due) {
            r->used = false;
            deliver((uint8_t)id, &r->msg, PEND_OTHER, -1);
        } else if (due < next) {
            next = due;
        }
    }
    // A reorder slot whose fault goes off is checked again within one plant tick.
    return next;
}

static slop_msg_t bench_msg(uint8_t type, uint16_t value)
{
    return (slop_msg_t){
        .ver = SLOP_MSG_VER,
        .type = type,
        .src = SLOP_ID_BENCH,
        .seq = s_seq++,
        .value = value,
    };
}

static void send_sim(uint8_t dst_id, uint16_t level)
{
    if (!s_peer[dst_id].known) {
        return;
    }
    slop_msg_t m = bench_msg(SLOP_MSG_SIM, level);
    const char *act = deliver(dst_id, &m, PEND_OTHER, -1) ? "fwd" : "drop";
    print_msg(esp_timer_get_time(), &m, slop_id_name(dst_id), act);
}

static void plant_tick(void)
{
    state_lock();
    int64_t now_ms = esp_timer_get_time() / 1000;
    const sim_input_t in = {
        .now_ms = now_ms,
        .cmd_msg = s_cmd_msg,
        .cmd = s_cmd_on,
        .relay = s_pump_on,
        .stuck = faults_stuck_pump(&s_faults),
    };
    s_cmd_msg = false;
    uint16_t tank = 0;
    uint16_t cistern = 0;
    bool pump = false;
    sim_step(&in, &tank, &cistern, &pump);
    s_pump_on = pump;
    esp_err_t rerr = relays_set(PUMP_RELAY, pump, NULL);
    if (rerr != ESP_OK && rerr != ESP_ERR_INVALID_STATE) {
        // The relay did not take the plant output, so the relay and the plant disagree.
        static int64_t s_relay_warn_ms = -10000;
        if (now_ms - s_relay_warn_ms >= 10000) {
            s_relay_warn_ms = now_ms;
            ESP_LOGW(TAG, "relay %d set to %d failed: %s", PUMP_RELAY, pump,
                     esp_err_to_name(rerr));
        }
    }
    send_sim(SLOP_ID_TANK, tank);
    send_sim(SLOP_ID_CISTERN, cistern);
    char line[128];
    if (bench_fmt_plant(line, sizeof(line), now_ms, tank, cistern, pump) >= 0) {
        printf("%s\n", line);
    }
    state_unlock();
}

static int64_t pump_upkeep(int64_t now, int64_t *next_state)
{
    if (!s_peer[SLOP_ID_CONTROLLER].known) {
        s_pump_state_any = false;
        return INT64_MAX;
    }
    state_lock();
    bool on = s_pump_on;
    state_unlock();

    if (!s_pump_state_any || on != s_pump_state_sent || now >= *next_state) {
        slop_msg_t m = bench_msg(SLOP_MSG_PUMP_STATE, on ? 1 : 0);
        const char *act = route(SLOP_ID_BENCH, SLOP_ID_CONTROLLER, &m, -1);
        print_msg(now, &m, slop_id_name(SLOP_ID_CONTROLLER), act);
        s_pump_state_sent = on;
        s_pump_state_any = true;
        *next_state = now + PUMP_STATE_PERIOD_US;
    }
    return *next_state;
}

static void on_rx(const slop_evt_t *e)
{
    const slop_msg_t *m = &e->msg;
    const char *dst = slop_id_name(SLOP_ID_BENCH);
    const char *act = "drop";
    bool from_node = slop_id_is_node(m->src);

    if (from_node && m->type == SLOP_MSG_HELLO) {
        learn(m->src, e->mac, e->t_us, e->rssi);
    }
    bool trusted = from_node && s_peer[m->src].known &&
                   memcmp(s_peer[m->src].mac, e->mac, 6) == 0;
    if (trusted) {
        // Bench bookkeeping runs for a node_down node too: only its frames are dropped.
        s_peer[m->src].last_heard_us = e->t_us;
        track_seq(&s_peer[m->src], m);
        state_lock();
        bool down = (faults_mask(&s_faults, FAULT_NODE_DOWN) & FAULT_NODE_BIT(m->src)) != 0;
        state_unlock();
        switch (m->type) {
        case SLOP_MSG_LEVEL:
            if (m->src == SLOP_ID_TANK || m->src == SLOP_ID_CISTERN) {
                dst = slop_id_name(SLOP_ID_CONTROLLER);
                act = route(m->src, SLOP_ID_CONTROLLER, m, e->t_us);
            }
            break;
        case SLOP_MSG_PUMP_CMD:
            if (m->src == SLOP_ID_CONTROLLER) {
                act = route(m->src, SLOP_ID_BENCH, m, e->t_us);
            }
            break;
        case SLOP_MSG_HELLO:
        case SLOP_MSG_STATE:
            act = down ? "drop" : "fwd";
            break;
        default:
            break;
        }
    }
    print_msg(e->t_us, m, dst, act);
}

static void print_stats(int64_t now)
{
    int64_t avg = s_fwd_ok ? s_delay_sum / s_fwd_ok : 0;
    int64_t min = s_fwd_ok ? s_delay_min : 0;
    ESP_LOGI(TAG,
             "stats up=%" PRId64 "s boot=%" PRIu32 " reset=%s fwd=%" PRIu32
             " delay_us min/avg/max=%" PRId64 "/%" PRId64 "/%" PRId64 " send_fail=%" PRIu32
             " tx_mismatch=%" PRIu32 " pending_full=%" PRIu32 " hold_full=%" PRIu32
             " q_overflow=%" PRIu32
             " rx_bad=%" PRIu32,
             now / 1000000, slop_boot_count(), slop_boot_reset_reason(), s_fwd_ok, min, avg,
             s_delay_max, s_send_fail, s_tx_mismatch, s_pending_full, s_hold.full,
             slop_espnow_queue_overflows(), slop_espnow_rx_dropped());
    uint8_t pins = 0;
    bool rb = relays_readback(&pins) == ESP_OK;
    state_lock();
    uint32_t power = faults_mask(&s_faults, FAULT_POWER);
    state_unlock();
    ESP_LOGI(TAG, "stats relays ready=%d cmd=0x%02x pins=%s0x%02x power=0x%02" PRIx32,
             relays_ready(), relays_mask(), rb ? "" : "?", rb ? pins : 0, power);
    size_t count = 0;
    const uint8_t *ids = slop_node_ids(&count);
    for (size_t i = 0; i < count; i++) {
        uint8_t id = ids[i];
        const peer_t *p = &s_peer[id];
        ESP_LOGI(TAG,
                 "stats %s known=%d rx=%" PRIu32 " lost=%" PRIu32 " dup=%" PRIu32
                 " refused=%" PRIu32,
                 slop_id_name(id), p->known, p->seq.rx, p->seq.gaps, p->seq.dup, p->refused);
    }
}

static bool on_cmd_plant(void *ctx, int tank, int cistern)
{
    (void)ctx;
    state_lock();
    bool ok = sim_set(tank, cistern);
    state_unlock();
    return ok;
}

static void print_fault(fault_kind_t k, const char *node, bool on)
{
    char line[128];
    if (bench_fmt_fault(line, sizeof(line), esp_timer_get_time() / 1000, fault_kind_name(k),
                        node, on) >= 0) {
        printf("%s\n", line);
    }
}

// Switch the feed relay of node id. The caller holds the state lock.
static bool set_power_relay(uint8_t id, bool on)
{
    int ch = faults_power_relay(id);
    esp_err_t err = ch != 0 ? relays_set(ch, on, NULL) : ESP_ERR_INVALID_ARG;
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "power %s: relay %d: %s", slop_id_name(id), ch, esp_err_to_name(err));
        return false;
    }
    return true;
}

// {"cmd":"clear"}: every fault off. One `fault ... "on":false` line per non-power fault that
// was on, and one with `node` per node whose power came back. ok:false when a feed relay
// could not be switched back: that node's power fault stays on and gets no line.
static bool on_cmd_clear(void *ctx)
{
    (void)ctx;
    state_lock();
    faults_t was = s_faults;
    uint32_t kept = 0;
    uint32_t restored = 0;
    uint32_t power = faults_mask(&was, FAULT_POWER);
    for (uint8_t id = 0; id < SLOP_ID_COUNT; id++) {
        if ((power & FAULT_NODE_BIT(id)) == 0) {
            continue;
        }
        if (set_power_relay(id, false)) {
            restored |= FAULT_NODE_BIT(id);
        } else {
            kept |= FAULT_NODE_BIT(id);
        }
    }
    faults_clear(&s_faults, kept);
    s_cmd_msg = false;
    s_cmd_on = false;
    s_pump_on = false;
    sim_reset();
    state_unlock();
    for (int k = 0; k < FAULT_KIND_COUNT; k++) {
        if (k != FAULT_POWER && faults_mask(&was, (fault_kind_t)k) != 0) {
            print_fault((fault_kind_t)k, NULL, false);
        }
    }
    for (uint8_t id = 0; id < SLOP_ID_COUNT; id++) {
        if (restored & FAULT_NODE_BIT(id)) {
            print_fault(FAULT_POWER, slop_id_name(id), false);
            ESP_LOGI(TAG, "%s power back: it boots and needs a bench HELLO (about 1 s) "
                          "before it sends again", slop_id_name(id));
        }
    }
    return kept == 0;
}

// {"cmd":"fault","kind":...,"node":...,"on":...}. Rules in faults.h.
static bool on_cmd_fault(void *ctx, const char *kind, const char *node, bool on)
{
    (void)ctx;
    fault_kind_t k;
    state_lock();
    faults_t next = s_faults;
    bool ok = faults_apply_cmd(&next, kind, node, on, &k);
    // power: the mask changes only when the feed relay took the state.
    if (ok && k == FAULT_POWER) {
        ok = set_power_relay(slop_id_by_name(node), on);
    }
    if (ok) {
        s_faults = next;
    }
    state_unlock();
    if (!ok) {
        ESP_LOGW(TAG, "fault refused: kind %s node %s", kind, node != NULL ? node : "-");
        return false;
    }
    print_fault(k, node, on);
    if (k == FAULT_POWER) {
        if (on) {
            ESP_LOGI(TAG, "%s power cut: no LEVEL from it until power returns", node);
        } else {
            ESP_LOGI(TAG, "%s power back: it boots and needs a bench HELLO (about 1 s) "
                          "before it sends again", node);
        }
    }
    return true;
}

// {"cmd":"relay","ch":1..8,"on":...}. The feed relays (POWER_RELAY_*) are refused: only the
// power fault drives them, so the fault mask matches the relays and `clear` restores power.
// The pump relay only while stuck_pump holds it (otherwise the plant output overwrites it on
// the next tick). ok:false when the expander is down. The ack has no reason field, so the
// reason goes to the ESP log.
static bool on_cmd_relay(void *ctx, int ch, bool on)
{
    (void)ctx;
    if (ch == POWER_RELAY_TANK || ch == POWER_RELAY_CISTERN) {
        ESP_LOGW(TAG, "relay %d refused: only the power fault drives it", ch);
        return false;
    }
    state_lock();
    bool ok = true;
    if (ch == PUMP_RELAY) {
        ok = faults_stuck_pump(&s_faults);
        if (!ok) {
            ESP_LOGW(TAG, "relay %d refused: needs stuck_pump, the plant drives it every tick",
                     ch);
        }
    }
    if (ok) {
        esp_err_t err = relays_set(ch, on, NULL);
        ok = err == ESP_OK;
        if (!ok) {
            ESP_LOGW(TAG, "relay %d: %s", ch, esp_err_to_name(err));
        } else if (ch == PUMP_RELAY) {
            s_pump_on = on;
        }
    }
    state_unlock();
    return ok;
}

static void ensure_radio(QueueHandle_t *q)
{
    if (!slop_espnow_ready()) {
        slop_espnow_retry();
        if (*q == NULL && slop_espnow_ready()) {
            *q = slop_espnow_init();
        }
    }
    if (slop_espnow_ready() && !s_bcast_added) {
        if (slop_espnow_add_peer(SLOP_BROADCAST_MAC) == ESP_OK) {
            s_bcast_added = true;
        }
    }
}

void app_main(void)
{
    // Fail-safe first: pump off, every node powered. On failure the hub runs without relays.
    esp_err_t relay_err = relays_init();
    if (relay_err != ESP_OK) {
        ESP_LOGE(TAG, "relays down (%s): relay commands ack ok:false",
                 esp_err_to_name(relay_err));
    }
    s_state_mu = xSemaphoreCreateMutex();
    if (s_state_mu == NULL) {
        ESP_LOGE(TAG, "state mutex alloc failed");
    }
    sim_init();
    faults_init(&s_faults);
    hold_init(&s_hold);
    slop_boot_init("bench");
    QueueHandle_t q = slop_espnow_init();
    ensure_radio(&q);

    const bench_cmd_ops_t ops = {
        .on_plant = on_cmd_plant,
        .on_clear = on_cmd_clear,
        .on_fault = on_cmd_fault,
        .on_relay = on_cmd_relay,
    };
    esp_err_t cmd_err = (s_state_mu != NULL) ? cmd_start(&ops, NULL) : ESP_ERR_NO_MEM;
    if (cmd_err != ESP_OK) {
        ESP_LOGE(TAG, "cmd_start failed: %s", esp_err_to_name(cmd_err));
    }

    uint8_t mac[6] = {0};
    char buf[18];
    esp_err_t mac_err = esp_read_mac(mac, ESP_MAC_WIFI_STA);
    if (mac_err != ESP_OK) {
        ESP_LOGW(TAG, "esp_read_mac failed: %s", esp_err_to_name(mac_err));
    }
    ESP_LOGI(TAG, "hub up, MAC %s, channel %d", slop_mac_str(mac, buf), SLOP_ESPNOW_CHANNEL);

    int64_t loop_start = esp_timer_get_time();
    int64_t next_hello = loop_start;
    int64_t next_tick = loop_start;
    int64_t next_pump_state = loop_start;
    int64_t next_stats = next_hello + STATS_PERIOD_US;
    for (;;) {
        int64_t now = esp_timer_get_time();
        ensure_radio(&q);
        if (s_hello_ok && now - loop_start >= HEALTHY_AFTER_US) {
            slop_boot_mark_valid();
        }
        if (now >= next_hello) {
            send_hello();
            next_hello += HELLO_PERIOD_US;
            if (next_hello < now) {
                next_hello = now + HELLO_PERIOD_US;
            }
        }
        if (now >= next_tick) {
            plant_tick();
            next_tick += TICK_US;
            if (next_tick < now) {
                next_tick = now + TICK_US;
            }
        }
        if (now >= next_stats) {
            if (!relays_ready() && relays_init() == ESP_OK) {
                ESP_LOGI(TAG, "relays up after a retry");
            }
            print_stats(now);
            next_stats += STATS_PERIOD_US;
            if (next_stats < now) {
                next_stats = now + STATS_PERIOD_US;
            }
        }
        int64_t next = release_held(now);
        int64_t next_pump = pump_upkeep(now, &next_pump_state);
        if (next_pump < next) next = next_pump;
        if (next_hello < next) next = next_hello;
        if (next_tick < next) next = next_tick;
        if (next_stats < next) next = next_stats;

        int64_t wait_us = next - esp_timer_get_time();
        TickType_t wait = wait_us > 0 ? pdMS_TO_TICKS(wait_us / 1000) + 1 : 0;
        if (q != NULL) {
            slop_evt_t e;
            if (xQueueReceive(q, &e, wait) == pdTRUE) {
                if (e.kind == SLOP_EVT_RX) {
                    on_rx(&e);
                } else {
                    on_tx_done(&e);
                }
            }
        } else {
            vTaskDelay(wait > 0 ? wait : 1);
        }
    }
}
