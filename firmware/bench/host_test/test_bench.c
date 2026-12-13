#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "bench_proto.h"
#include "faults.h"
#include "relays.h"
#include "sim.h"
#include "slop_msg.h"

typedef struct {
    bool cleared;
    bool pending_cmd;
    int last_tank;
    int last_cistern;
    bool fault_called;
    char fault_kind[BENCH_STR_MAX];
    bool fault_has_node;
    char fault_node[BENCH_STR_MAX];
    bool fault_on;
    bool relay_called;
    int relay_ch;
    bool relay_on;
} mock_ctx_t;

static bool mock_plant(void *vctx, int tank, int cistern)
{
    mock_ctx_t *ctx = (mock_ctx_t *)vctx;
    ctx->last_tank = tank;
    ctx->last_cistern = cistern;
    return sim_set(tank, cistern);
}

static bool mock_clear(void *vctx)
{
    mock_ctx_t *ctx = (mock_ctx_t *)vctx;
    ctx->cleared = true;
    ctx->pending_cmd = false;
    sim_reset();
    return true;
}

static bool mock_fault(void *vctx, const char *kind, const char *node, bool on)
{
    mock_ctx_t *ctx = (mock_ctx_t *)vctx;
    ctx->fault_called = true;
    snprintf(ctx->fault_kind, sizeof(ctx->fault_kind), "%s", kind);
    ctx->fault_has_node = (node != NULL);
    if (node != NULL) {
        snprintf(ctx->fault_node, sizeof(ctx->fault_node), "%s", node);
    } else {
        ctx->fault_node[0] = '\0';
    }
    ctx->fault_on = on;
    return true;
}

static bool mock_relay(void *vctx, int ch, bool on)
{
    mock_ctx_t *ctx = (mock_ctx_t *)vctx;
    ctx->relay_called = true;
    ctx->relay_ch = ch;
    ctx->relay_on = on;
    return true;
}

static void test_agents_examples_parse_and_format(void)
{
    char buf[256];
    bench_ev_t ev;

    const char *ex_msg =
        "@L {\"t\":1234,\"ev\":\"msg\",\"src\":\"tank\",\"dst\":\"controller\","
        "\"type\":\"LEVEL\",\"seq\":7,\"val\":420,\"act\":\"fwd\"}";
    assert(bench_parse_log_line(ex_msg, &ev));
    assert(ev.kind == BENCH_EV_MSG);
    assert(ev.t == 1234);
    assert(strcmp(ev.u.msg.src, "tank") == 0);
    assert(strcmp(ev.u.msg.dst, "controller") == 0);
    assert(strcmp(ev.u.msg.type, "LEVEL") == 0);
    assert(ev.u.msg.seq == 7);
    assert(ev.u.msg.val == 420);
    assert(strcmp(ev.u.msg.act, "fwd") == 0);
    assert(bench_fmt_msg(buf, sizeof(buf), 1234, "tank", "controller", "LEVEL", 7, 420, "fwd") > 0);
    assert(strcmp(buf, ex_msg) == 0);

    const char *ex_relay3 = "@L {\"t\":1300,\"ev\":\"relay\",\"ch\":3,\"on\":true}";
    assert(bench_parse_log_line(ex_relay3, &ev));
    assert(ev.kind == BENCH_EV_RELAY && ev.t == 1300 && ev.u.relay.ch == 3 && ev.u.relay.on);
    assert(bench_fmt_relay(buf, sizeof(buf), 1300, 3, true) > 0);
    assert(strcmp(buf, ex_relay3) == 0);

    const char *ex_plant = "@L {\"t\":1400,\"ev\":\"plant\",\"tank\":930,\"cistern\":410,\"pump\":true}";
    assert(bench_parse_log_line(ex_plant, &ev));
    assert(ev.kind == BENCH_EV_PLANT && ev.t == 1400);
    assert(ev.u.plant.tank == 930 && ev.u.plant.cistern == 410 && ev.u.plant.pump);
    assert(bench_fmt_plant(buf, sizeof(buf), 1400, 930, 410, true) > 0);
    assert(strcmp(buf, ex_plant) == 0);

    const char *ex_fault_nd =
        "@L {\"t\":1450,\"ev\":\"fault\",\"kind\":\"node_down\",\"node\":\"tank\",\"on\":true}";
    assert(bench_parse_log_line(ex_fault_nd, &ev));
    assert(ev.kind == BENCH_EV_FAULT && ev.t == 1450);
    assert(strcmp(ev.u.fault.kind, "node_down") == 0);
    assert(ev.u.fault.has_node && strcmp(ev.u.fault.node, "tank") == 0 && ev.u.fault.on);
    assert(bench_fmt_fault(buf, sizeof(buf), 1450, "node_down", "tank", true) > 0);
    assert(strcmp(buf, ex_fault_nd) == 0);

    const char *ex_ack12 = "@L {\"t\":1451,\"ev\":\"ack\",\"id\":12,\"ok\":true}";
    assert(bench_parse_log_line(ex_ack12, &ev));
    assert(ev.kind == BENCH_EV_ACK && ev.t == 1451 && ev.u.ack.id == 12 && ev.u.ack.ok);
    assert(bench_fmt_ack(buf, sizeof(buf), 1451, 12, true) > 0);
    assert(strcmp(buf, ex_ack12) == 0);

    const char *ex_relay1 = "@L {\"t\":2050,\"ev\":\"relay\",\"ch\":1,\"on\":true}";
    assert(bench_parse_log_line(ex_relay1, &ev));
    assert(ev.kind == BENCH_EV_RELAY && ev.t == 2050 && ev.u.relay.ch == 1 && ev.u.relay.on);

    const char *ex_fault_pw =
        "@L {\"t\":2050,\"ev\":\"fault\",\"kind\":\"power\",\"node\":\"tank\",\"on\":true}";
    assert(bench_parse_log_line(ex_fault_pw, &ev));
    assert(ev.kind == BENCH_EV_FAULT && ev.t == 2050);
    assert(strcmp(ev.u.fault.kind, "power") == 0 && ev.u.fault.has_node);
    assert(strcmp(ev.u.fault.node, "tank") == 0 && ev.u.fault.on);

    const char *ex_ack16 = "@L {\"t\":2051,\"ev\":\"ack\",\"id\":16,\"ok\":true}";
    assert(bench_parse_log_line(ex_ack16, &ev));
    assert(ev.kind == BENCH_EV_ACK && ev.t == 2051 && ev.u.ack.id == 16 && ev.u.ack.ok);

    // Fault without node round-trip, and remaining act values + ok:false ack.
    assert(bench_fmt_fault(buf, sizeof(buf), 3000, "drop", NULL, false) > 0);
    assert(strcmp(buf, "@L {\"t\":3000,\"ev\":\"fault\",\"kind\":\"drop\",\"on\":false}") == 0);
    assert(bench_parse_log_line(buf, &ev));
    assert(ev.kind == BENCH_EV_FAULT && !ev.u.fault.has_node && !ev.u.fault.on);

    const char *acts[] = {"fwd", "drop", "delay", "dup", "reorder"};
    for (size_t i = 0; i < sizeof(acts) / sizeof(acts[0]); i++) {
        assert(bench_fmt_msg(buf, sizeof(buf), 3100, "tank", "controller", "LEVEL", 8, 500,
                             acts[i]) > 0);
        assert(bench_parse_log_line(buf, &ev));
        assert(ev.kind == BENCH_EV_MSG && strcmp(ev.u.msg.act, acts[i]) == 0);
    }
    assert(bench_fmt_ack(buf, sizeof(buf), 3200, 99, false) > 0);
    assert(bench_parse_log_line(buf, &ev));
    assert(ev.kind == BENCH_EV_ACK && ev.u.ack.id == 99 && !ev.u.ack.ok);

    // Leading free text and trailing CRLF before `@L `.
    assert(bench_parse_log_line("I (12) boot: hi@L {\"t\":5,\"ev\":\"ack\",\"id\":2,\"ok\":true}\r\n",
                                &ev));
    assert(ev.kind == BENCH_EV_ACK && ev.t == 5 && ev.u.ack.id == 2 && ev.u.ack.ok);

    // Truncation returns -1.
    assert(bench_fmt_ack(buf, 10, 1, 1, true) == -1);
}

static void test_log_parse_rejects_invalid(void)
{
    bench_ev_t ev;
    assert(!bench_parse_log_line("I (123) bench: hub up", &ev));
    assert(!bench_parse_log_line("@C {\"id\":1,\"cmd\":\"clear\"}", &ev));
    assert(!bench_parse_log_line("@L {\"t\":1,\"ev\":\"msg\"", &ev));
    assert(!bench_parse_log_line("@L {\"ev\":\"plant\"}", &ev));
    assert(!bench_parse_log_line("@L {\"t\":-1,\"ev\":\"ack\",\"id\":1,\"ok\":true}", &ev));
    assert(!bench_parse_log_line("@L {\"t\":1,\"ev\":\"unknown\"}", &ev));
    assert(!bench_parse_log_line(
        "@L {\"t\":1,\"ev\":\"msg\",\"src\":\"tank\",\"dst\":\"controller\","
        "\"type\":\"LEVEL\",\"seq\":1,\"val\":10,\"act\":\"bogus\"}",
        &ev));
    assert(!bench_parse_log_line(
        "@L {\"t\":1,\"ev\":\"fault\",\"kind\":\"drop\",\"node\":null,\"on\":true}", &ev));
    assert(!bench_parse_log_line(
        "@L {\"t\":1,\"ev\":\"plant\",\"tank\":1001,\"cistern\":500,\"pump\":false}", &ev));
    assert(!bench_parse_log_line(
        "@L {\"t\":1,\"ev\":\"ack\",\"id\":1,\"ok\":true} trailing", &ev));
}

static void test_cmd_dispatch_and_clear(void)
{
    sim_init();
    mock_ctx_t ctx = {0};
    const bench_cmd_ops_t c2_ops = {
        .on_plant = mock_plant,
        .on_clear = mock_clear,
        .on_fault = NULL,
        .on_relay = NULL,
    };

    uint32_t id = 0;
    bool ok = false;
    bool warn = false;

    // Non-@C line ignored silently.
    assert(!bench_cmd_dispatch("hello", &c2_ops, &ctx, &id, &ok, &warn));
    assert(!warn);

    // Valid plant command sets sim levels.
    assert(bench_cmd_dispatch("@C {\"id\":14,\"cmd\":\"plant\",\"tank\":200,\"cistern\":800}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 14 && ok && !warn);
    uint16_t tank = 0, cistern = 0;
    bool pump = false;
    sim_step(&(sim_input_t){.now_ms = 0, .cmd_msg = true, .cmd = true}, &tank, &cistern, &pump);
    assert(pump && tank == 202 && cistern == 798);

    // Out-of-range and non-integer plant values fail without altering sim state.
    assert(bench_cmd_dispatch("@C {\"id\":15,\"cmd\":\"plant\",\"tank\":1001,\"cistern\":500}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 15 && !ok && !warn);
    assert(bench_cmd_dispatch("@C {\"id\":16,\"cmd\":\"plant\",\"tank\":-1,\"cistern\":500}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 16 && !ok && !warn);
    assert(bench_cmd_dispatch("@C {\"id\":17,\"cmd\":\"plant\",\"tank\":10.5,\"cistern\":500}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 17 && !ok && !warn);
    assert(bench_cmd_dispatch("@C {\"id\":18,\"cmd\":\"plant\",\"tank\":\"200\",\"cistern\":500}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 18 && !ok && !warn);
    assert(ctx.last_tank == 200 && ctx.last_cistern == 800);
    sim_step(&(sim_input_t){.now_ms = 50}, &tank, &cistern, &pump);
    assert(pump && tank == 204 && cistern == 796);

    // clear resets plant to init (500, 500, pump=false) and formats ack with bench uptime t.
    assert(bench_cmd_dispatch("@C {\"id\":19,\"cmd\":\"clear\"}", &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 19 && ok && !warn && ctx.cleared);
    char ack_line[96];
    assert(bench_fmt_ack(ack_line, sizeof(ack_line), 4321, id, ok) > 0);
    bench_ev_t ev;
    assert(bench_parse_log_line(ack_line, &ev));
    assert(ev.kind == BENCH_EV_ACK && ev.t == 4321 && ev.u.ack.id == 19 && ev.u.ack.ok);

    sim_step(&(sim_input_t){.now_ms = 100}, &tank, &cistern, &pump);
    assert(!pump && tank == 500 && cistern == 500);

    // In C2 (on_fault/on_relay NULL), valid fault/relay commands still get exactly one ack ok:false.
    assert(bench_cmd_dispatch("@C {\"id\":19,\"cmd\":\"fault\",\"kind\":\"drop\",\"on\":true}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 19 && !ok && !warn);
    assert(bench_cmd_dispatch("@C {\"id\":20,\"cmd\":\"relay\",\"ch\":3,\"on\":true}",
                              &c2_ops, &ctx, &id, &ok, &warn));
    assert(id == 20 && !ok && !warn);

    // With callbacks wired, check fault/relay dispatch and `"node": null` rejection.
    const bench_cmd_ops_t full_ops = {
        .on_plant = mock_plant,
        .on_clear = mock_clear,
        .on_fault = mock_fault,
        .on_relay = mock_relay,
    };
    assert(bench_cmd_dispatch(
        "@C {\"id\":21,\"cmd\":\"fault\",\"kind\":\"node_down\",\"node\":\"tank\",\"on\":true}",
        &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 21 && ok && ctx.fault_called && ctx.fault_has_node);
    assert(strcmp(ctx.fault_kind, "node_down") == 0 && strcmp(ctx.fault_node, "tank") == 0);

    ctx.fault_called = false;
    assert(bench_cmd_dispatch("@C {\"id\":22,\"cmd\":\"fault\",\"kind\":\"drop\",\"on\":true}",
                              &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 22 && ok && ctx.fault_called && !ctx.fault_has_node);

    ctx.fault_called = false;
    assert(bench_cmd_dispatch(
        "@C {\"id\":23,\"cmd\":\"fault\",\"kind\":\"drop\",\"node\":null,\"on\":true}",
        &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 23 && !ok && !ctx.fault_called);

    assert(bench_cmd_dispatch("@C {\"id\":24,\"cmd\":\"relay\",\"ch\":3,\"on\":true}",
                              &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 24 && ok && ctx.relay_called && ctx.relay_ch == 3 && ctx.relay_on);

    // Unknown command and malformed JSON with readable id -> ack ok:false.
    assert(bench_cmd_dispatch("@C {\"id\":25,\"cmd\":\"bogus\"}", &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 25 && !ok && !warn);
    assert(bench_cmd_dispatch("@C {\"id\":26,\"cmd\":", &full_ops, &ctx, &id, &ok, &warn));
    assert(id == 26 && !ok && !warn);

    // Missing/invalid id or malformed JSON without readable id -> no ack, warn=true.
    assert(!bench_cmd_dispatch("@C {\"cmd\":\"clear\"}", &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
    assert(!bench_cmd_dispatch("@C {\"id\":-1,\"cmd\":\"clear\"}", &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
    assert(!bench_cmd_dispatch("@C {\"id\":1.5,\"cmd\":\"clear\"}", &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
    assert(!bench_cmd_dispatch("@C {\"id\":4294967296,\"cmd\":\"clear\"}",
                               &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
    assert(!bench_cmd_dispatch("@C {\"id\":12.5,bad", &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
    assert(!bench_cmd_dispatch("@C not json", &full_ops, &ctx, &id, &ok, &warn));
    assert(warn);
}

static void test_line_reader_limits(void)
{
    bench_line_reader_t r;
    bench_line_reader_init(&r);

    // Exact max (255 bytes) + '\n' succeeds.
    for (int i = 0; i < BENCH_CMD_LINE_MAX - 1; i++) {
        assert(bench_line_feed(&r, 'a') == 0);
    }
    assert(bench_line_feed(&r, '\n') == 1);
    assert(strlen(r.buf) == BENCH_CMD_LINE_MAX - 1);

    // 256 bytes + '\n' overflows and recovers cleanly on next line.
    for (int i = 0; i < BENCH_CMD_LINE_MAX; i++) {
        assert(bench_line_feed(&r, 'b') == 0);
    }
    assert(bench_line_feed(&r, '\n') == -1);

    const char *ok_line = "@C {\"id\":1,\"cmd\":\"clear\"}\r\n";
    for (size_t i = 0; ok_line[i] != '\0'; i++) {
        int rc = bench_line_feed(&r, (uint8_t)ok_line[i]);
        if (ok_line[i] == '\n') {
            assert(rc == 1);
        } else {
            assert(rc == 0);
        }
    }
    assert(strcmp(r.buf, "@C {\"id\":1,\"cmd\":\"clear\"}") == 0);
}

static void test_plant_timeout(void)
{
    sim_init();
    uint16_t tank = 0, cistern = 0;
    bool pump = false;

    // Fresh PUMP_CMD=true at t=0 runs pump for 1000 ms (CMD_TIMEOUT_MS), drops out at t=1100.
    sim_step(&(sim_input_t){.now_ms = 0, .cmd_msg = true, .cmd = true}, &tank, &cistern, &pump);
    assert(pump && tank == 502 && cistern == 498);

    sim_step(&(sim_input_t){.now_ms = 1000, .cmd_msg = false, .cmd = true}, &tank, &cistern, &pump);
    assert(pump && tank == 504 && cistern == 496);

    sim_step(&(sim_input_t){.now_ms = 1100, .cmd_msg = false, .cmd = true}, &tank, &cistern, &pump);
    assert(!pump && tank == 504 && cistern == 496);
}

static void test_fault_cmd_rules(void)
{
    faults_t f;
    faults_init(&f);
    fault_kind_t k;
    // node_down needs a node; stuck_pump takes none; power needs a node with a feed relay.
    assert(!faults_apply_cmd(&f, "node_down", NULL, true, &k));
    assert(!faults_apply_cmd(&f, "stuck_pump", "tank", true, &k));
    assert(!faults_apply_cmd(&f, "power", NULL, true, &k));
    assert(!faults_apply_cmd(&f, "power", "controller", true, &k));
    assert(!faults_apply_cmd(&f, "power", "bench", true, &k));
    assert(!faults_apply_cmd(&f, "bogus", NULL, true, &k));
    assert(!faults_apply_cmd(&f, "drop", "bench", true, &k));
    assert(!faults_apply_cmd(&f, "drop", "nobody", true, &k));
    for (int i = 0; i < FAULT_KIND_COUNT; i++) {
        assert(faults_mask(&f, (fault_kind_t)i) == 0);
    }
    assert(faults_apply_cmd(&f, "stuck_pump", NULL, true, &k) && k == FAULT_STUCK_PUMP);
    assert(faults_stuck_pump(&f));
    assert(faults_apply_cmd(&f, "stuck_pump", NULL, false, &k));
    assert(!faults_stuck_pump(&f));
}

// The power fault maps tank and cistern to feed relays 1 and 2 (NC contacts, relay on =
// no power), and `clear` restores every feed except one whose relay write failed.
static void test_power_fault_relays(void)
{
    assert(faults_power_relay(SLOP_ID_TANK) == POWER_RELAY_TANK);
    assert(faults_power_relay(SLOP_ID_CISTERN) == POWER_RELAY_CISTERN);
    assert(faults_power_relay(SLOP_ID_CONTROLLER) == 0);
    assert(faults_power_relay(SLOP_ID_BENCH) == 0);

    faults_t f;
    faults_init(&f);
    fault_kind_t k;
    assert(faults_power_relays(&f) == 0);
    assert(faults_apply_cmd(&f, "power", "tank", true, &k) && k == FAULT_POWER);
    assert(faults_power_relays(&f) == (1u << (POWER_RELAY_TANK - 1)));
    assert(faults_apply_cmd(&f, "power", "cistern", true, &k));
    assert(faults_power_relays(&f) == 0x03);
    // Power never touches the pump relay or the network.
    assert((faults_power_relays(&f) & (1u << (PUMP_RELAY - 1))) == 0);
    assert(faults_net_act(&f, SLOP_ID_TANK, SLOP_ID_CONTROLLER) == NET_FWD);
    assert(faults_apply_cmd(&f, "power", "tank", false, &k));
    assert(faults_power_relays(&f) == (1u << (POWER_RELAY_CISTERN - 1)));

    // clear: everything off, power restored.
    assert(faults_apply_cmd(&f, "power", "tank", true, &k));
    assert(faults_apply_cmd(&f, "stuck_pump", NULL, true, &k));
    faults_clear(&f, 0);
    for (int i = 0; i < FAULT_KIND_COUNT; i++) {
        assert(faults_mask(&f, (fault_kind_t)i) == 0);
    }
    assert(faults_power_relays(&f) == 0);

    // clear with a failed cistern relay keeps only the cistern power fault.
    assert(faults_apply_cmd(&f, "power", "tank", true, &k));
    assert(faults_apply_cmd(&f, "power", "cistern", true, &k));
    assert(faults_apply_cmd(&f, "drop", NULL, true, &k));
    faults_clear(&f, FAULT_NODE_BIT(SLOP_ID_CISTERN));
    assert(faults_mask(&f, FAULT_DROP) == 0);
    assert(faults_mask(&f, FAULT_POWER) == FAULT_NODE_BIT(SLOP_ID_CISTERN));
    assert(faults_power_relays(&f) == (1u << (POWER_RELAY_CISTERN - 1)));
    // A kept node that had no power fault stays clear.
    faults_clear(&f, FAULT_NODE_BIT(SLOP_ID_TANK));
    assert(faults_mask(&f, FAULT_POWER) == 0);
}

static void test_fault_net_act(void)
{
    faults_t f;
    faults_init(&f);
    fault_kind_t k;
    const uint8_t T = SLOP_ID_TANK, C = SLOP_ID_CISTERN, P = SLOP_ID_CONTROLLER, B = SLOP_ID_BENCH;
    assert(faults_net_act(&f, T, P) == NET_FWD);

    // drop on every node: LEVEL, PUMP_CMD and PUMP_STATE all drop.
    assert(faults_apply_cmd(&f, "drop", NULL, true, &k));
    assert(faults_net_act(&f, T, P) == NET_DROP);
    assert(faults_net_act(&f, P, B) == NET_DROP);
    assert(faults_net_act(&f, B, P) == NET_DROP);
    assert(faults_apply_cmd(&f, "drop", NULL, false, &k));
    assert(faults_net_act(&f, T, P) == NET_FWD);

    // A node fault matches frames from or to that node only.
    assert(faults_apply_cmd(&f, "delay", "tank", true, &k));
    assert(faults_net_act(&f, T, P) == NET_DELAY);
    assert(faults_net_act(&f, C, P) == NET_FWD);
    assert(faults_apply_cmd(&f, "reorder", "cistern", true, &k));
    assert(faults_net_act(&f, C, P) == NET_REORDER);
    assert(faults_apply_cmd(&f, "dup", "controller", true, &k));
    assert(faults_net_act(&f, P, B) == NET_DUP);
    // Precedence: node_down beats delay, delay beats reorder, reorder beats dup.
    assert(faults_net_act(&f, T, P) == NET_DELAY);
    assert(faults_net_act(&f, C, P) == NET_REORDER);
    assert(faults_apply_cmd(&f, "node_down", "tank", true, &k));
    assert(faults_net_act(&f, T, P) == NET_DROP);
    assert(faults_net_act(&f, B, T) == NET_DROP);

    assert(strcmp(net_act_name(NET_FWD), "fwd") == 0);
    assert(strcmp(net_act_name(NET_REORDER), "reorder") == 0);
    assert(strcmp(fault_kind_name(FAULT_STUCK_PUMP), "stuck_pump") == 0);
}

static void test_hold_queue_fixed_size(void)
{
    hold_queue_t q;
    hold_init(&q);
    slop_msg_t m = {.ver = SLOP_MSG_VER, .type = SLOP_MSG_LEVEL, .src = SLOP_ID_TANK};
    assert(hold_next_due(&q) == INT64_MAX);
    for (int i = 0; i < FAULT_HOLD_LEN; i++) {
        m.seq = (uint8_t)i;
        assert(hold_push(&q, SLOP_ID_CONTROLLER, &m, 1000 - i));
    }
    // Full: the next frame is refused and counted.
    assert(!hold_push(&q, SLOP_ID_CONTROLLER, &m, 5000));
    assert(q.full == 1);
    assert(hold_next_due(&q) == 1000 - (FAULT_HOLD_LEN - 1));

    uint8_t dst = 0;
    slop_msg_t out;
    assert(!hold_pop_due(&q, 0, &dst, &out));
    // Earliest due first.
    assert(hold_pop_due(&q, 1000, &dst, &out));
    assert(dst == SLOP_ID_CONTROLLER && out.seq == FAULT_HOLD_LEN - 1);
    int n = 1;
    while (hold_pop_due(&q, 1000, &dst, &out)) {
        n++;
    }
    assert(n == FAULT_HOLD_LEN && out.seq == 0);
    assert(hold_next_due(&q) == INT64_MAX);
    assert(hold_push(&q, SLOP_ID_CONTROLLER, &m, 1));
}

static void test_plant_stuck_holds_relay(void)
{
    sim_init();
    uint16_t tank = 0, cistern = 0;
    bool pump = false;
    // Stuck on: PUMP_CMD 0 does not release the relay, nor does the timeout.
    sim_step(&(sim_input_t){.now_ms = 0, .cmd_msg = true, .cmd = false, .relay = true, .stuck = true},
             &tank, &cistern, &pump);
    assert(pump);
    sim_step(&(sim_input_t){.now_ms = 5000, .relay = true, .stuck = true}, &tank, &cistern, &pump);
    assert(pump);
    // Released: the relay follows the (old, off) PUMP_CMD again.
    sim_step(&(sim_input_t){.now_ms = 5100, .relay = true, .stuck = false}, &tank, &cistern, &pump);
    assert(!pump);
}

int main(void)
{
    test_agents_examples_parse_and_format();
    test_log_parse_rejects_invalid();
    test_cmd_dispatch_and_clear();
    test_line_reader_limits();
    test_plant_timeout();
    test_fault_cmd_rules();
    test_power_fault_relays();
    test_fault_net_act();
    test_hold_queue_fixed_size();
    test_plant_stuck_holds_relay();
    printf("bench host test: ok\n");
    return 0;
}
