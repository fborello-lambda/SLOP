// Host test of main/ui_logic.c: table-driven fields and names, verdict, faults, and agreement
// with the generated logic.c. Plain C asserts, no LVGL; run it with ./run.sh.

#undef NDEBUG
#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

#include "logic.h"
#include "ui_logic.h"

// The fallback tables in ui_fields.h must match logic.h. ui_logic.c already asserts the
// struct layout at compile time; these pin the same facts in the test so a drift fails here
// with a readable name even if ui_logic.c is changed.
#define T_MIRROR(name, type) type name;
typedef struct {
    LOGIC_OUTPUT_FIELDS(T_MIRROR)
} out_mirror_t;
_Static_assert(sizeof(out_mirror_t) == sizeof(logic_output_t), "LOGIC_OUTPUT_FIELDS size");
#define T_OFFSET(name, type)                                                          \
    _Static_assert(offsetof(out_mirror_t, name) == offsetof(logic_output_t, name), \
                   "LOGIC_OUTPUT_FIELDS offset of " #name);
LOGIC_OUTPUT_FIELDS(T_OFFSET)
#define T_MODE(c, name) _Static_assert(LOGIC_MODE_##c >= 0, "LOGIC_MODE_NAMES: " #c);
LOGIC_MODE_NAMES(T_MODE)

#define S(x) ((int64_t)(x) * 1000 * 1000)
#define MS(x) ((int64_t)(x) * 1000)

static ui_sample_t sample(uint16_t value, int64_t at_us, int64_t changed_us)
{
    ui_sample_t s = {.value = value, .at_us = at_us, .changed_us = changed_us};
    return s;
}

static void test_fresh(void)
{
    ui_sample_t never = {0};
    assert(!ui_fresh(S(1), &never));

    ui_sample_t s = sample(1, S(10), S(10));
    assert(ui_fresh(S(10), &s));
    assert(ui_fresh(S(13), &s));            // exactly 3 s old: still fresh
    assert(!ui_fresh(S(13) + 1, &s));       // older than 3 s: STALE
}

static void test_note(void)
{
    ui_sample_t s = {0};
    ui_sample_note(&s, 0, S(1));
    assert(s.value == 0 && s.at_us == S(1) && s.changed_us == S(1));  // first value is a change
    ui_sample_note(&s, 0, S(2));
    assert(s.at_us == S(2) && s.changed_us == S(1));                  // same value, no change
    ui_sample_note(&s, 1, S(3));
    assert(s.value == 1 && s.at_us == S(3) && s.changed_us == S(3));
    ui_sample_note(&s, 2, S(4));                                      // 1 and 2 both mean on
    assert(s.changed_us == S(3));

    ui_sample_t z = {0};
    ui_sample_note(&z, 1, 0);  // time 0 is "never", so a note at 0 counts as 1 us
    assert(z.at_us == 1 && z.changed_us == 1);
}

static void check_dur(int64_t us, const char *want)
{
    char buf[16];
    ui_fmt_dur(buf, sizeof(buf), us);
    if (strcmp(buf, want) != 0) {
        fprintf(stderr, "ui_fmt_dur(%lld) = \"%s\", want \"%s\"\n", (long long)us, buf, want);
        assert(0);
    }
}

static void test_fmt_dur(void)
{
    check_dur(-5, "0.0 s");
    check_dur(MS(400), "0.4 s");
    check_dur(MS(59999), "59.9 s");
    check_dur(S(60), "60 s");
    check_dur(S(599), "599 s");
    check_dur(S(600), "10 min");
    check_dur(S(3600), "60 min");
    check_dur(S(600 * 60) - 1, "599 min");
    check_dur(S(600 * 60), "10 h");
    check_dur(S((int64_t)UI_DUR_MAX_H * 3600 * 10), "99999 h");  // clamped
}

static ui_pump_verdict_t verdict(ui_sample_t cmd, ui_sample_t rel, int64_t now)
{
    return ui_pump_verdict(&cmd, &rel, now);
}

static void test_verdict_no_data(void)
{
    ui_sample_t none = {0};
    assert(verdict(none, none, S(5)) == UI_PUMP_NO_DATA);
    assert(verdict(sample(1, S(1), S(1)), none, S(2)) == UI_PUMP_NO_DATA);
    assert(verdict(none, sample(1, S(1), S(1)), S(2)) == UI_PUMP_NO_DATA);
}

static void test_verdict_stale(void)
{
    // The relay sample is older than 3 s: no comparison, whatever the values are.
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel_same = sample(1, S(11), S(11));
    ui_sample_t rel_diff = sample(0, S(11), S(1));
    assert(verdict(cmd, rel_same, S(14)) == UI_PUMP_FOLLOWS);
    assert(verdict(cmd, rel_same, S(14) + 1) == UI_PUMP_STALE);
    assert(verdict(cmd, rel_diff, S(20)) == UI_PUMP_STALE);
}

static void test_verdict_waiting_then_mismatch(void)
{
    // Command goes ON at 10 s, relay still reports OFF (fresh, every second).
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel = sample(0, S(10) + MS(5), S(2));
    assert(verdict(cmd, rel, S(10) + MS(10)) == UI_PUMP_WAITING);     // never green here
    assert(verdict(cmd, rel, S(10) + MS(1500)) == UI_PUMP_WAITING);   // 1.5 s: still debounce
    rel.at_us = S(11) + MS(5);
    assert(verdict(cmd, rel, S(11) + MS(501)) == UI_PUMP_MISMATCH);   // over 1.5 s
}

static void test_verdict_mismatch_starts_at_relay_change(void)
{
    // Command ON since 10 s and followed; the relay drops to OFF at 20 s (stuck relay case).
    ui_sample_t cmd = sample(1, S(15), S(10));
    ui_sample_t rel = sample(0, S(20), S(20));
    assert(verdict(cmd, rel, S(21)) == UI_PUMP_WAITING);
    rel.at_us = S(21) + MS(600);
    assert(verdict(cmd, rel, S(21) + MS(600)) == UI_PUMP_MISMATCH);
}

static void test_verdict_follows_needs_post_command_state(void)
{
    // Relay reported ON at 9.5 s, command goes ON at 10 s: values match, but that PUMP_STATE
    // came before the command, so it does not prove the relay followed it.
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel = sample(1, S(9) + MS(500), S(5));
    assert(verdict(cmd, rel, S(10) + MS(100)) == UI_PUMP_WAITING);
    // The next PUMP_STATE after the command confirms it.
    rel.at_us = S(10) + MS(20);
    assert(verdict(cmd, rel, S(10) + MS(100)) == UI_PUMP_FOLLOWS);
    // A command re-sent with the same value is not a change: it keeps the confirmation.
    cmd.at_us = S(11);
    assert(verdict(cmd, rel, S(12)) == UI_PUMP_FOLLOWS);
}

static void test_verdict_follows_after_relay_catches_up(void)
{
    ui_sample_t cmd = sample(0, S(30), S(30));
    ui_sample_t rel = sample(0, S(30) + MS(8), S(30) + MS(8));
    assert(verdict(cmd, rel, S(30) + MS(250)) == UI_PUMP_FOLLOWS);
}

static void test_verdict_command_flip_restarts_debounce(void)
{
    // Command ON since 10 s, relay stuck OFF: MISMATCH by 11.6 s.
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel = sample(0, S(11) + MS(500), S(2));
    assert(verdict(cmd, rel, S(11) + MS(600)) == UI_PUMP_MISMATCH);
    // The command flips OFF and back ON at 11.8 s: the 1.5 s debounce starts again.
    cmd = sample(1, S(11) + MS(800), S(11) + MS(800));
    rel.at_us = S(12);
    assert(verdict(cmd, rel, S(12) + MS(100)) == UI_PUMP_WAITING);
    rel.at_us = S(13) + MS(300);
    assert(verdict(cmd, rel, S(13) + MS(400)) == UI_PUMP_MISMATCH);
}

static void test_verdict_stale_then_mismatch_skips_waiting(void)
{
    // Intended: the difference began long before the relay went quiet, so when a fresh
    // PUMP_STATE returns with the same wrong value the tile goes straight to MISMATCH.
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel = sample(0, S(5), S(2));
    assert(verdict(cmd, rel, S(20)) == UI_PUMP_STALE);
    rel.at_us = S(20);
    assert(verdict(cmd, rel, S(20) + MS(10)) == UI_PUMP_MISMATCH);
}

static void test_verdict_any_nonzero_is_on(void)
{
    ui_sample_t cmd = sample(1, S(10), S(10));
    ui_sample_t rel = sample(2, S(10) + MS(5), S(10) + MS(5));
    assert(verdict(cmd, rel, S(10) + MS(10)) == UI_PUMP_FOLLOWS);
}

static void test_verdict_names(void)
{
    assert(strcmp(ui_pump_verdict_name(UI_PUMP_NO_DATA), "NO_DATA") == 0);
    assert(strcmp(ui_pump_verdict_name(UI_PUMP_STALE), "STALE") == 0);
    assert(strcmp(ui_pump_verdict_name(UI_PUMP_WAITING), "WAITING") == 0);
    assert(strcmp(ui_pump_verdict_name(UI_PUMP_MISMATCH), "MISMATCH") == 0);
    assert(strcmp(ui_pump_verdict_name(UI_PUMP_FOLLOWS), "FOLLOWS") == 0);
}


static void test_fields(void)
{
    // One entry per logic_output_t field, in order; the names are the spec names.
    int n = 0;
#define T_CHECK(name, type)                             \
    assert(strcmp(ui_out_name(n), #name) == 0);         \
    assert(ui_out_find(#name) == n);                    \
    n++;
    LOGIC_OUTPUT_FIELDS(T_CHECK)
#undef T_CHECK
    assert(n == UI_OUT_COUNT && n <= UI_OUT_MAX);
    assert(ui_out_name(UI_OUT_COUNT) == NULL && ui_out_name(-1) == NULL);
    assert(ui_out_find("no_such_field") == -1);

    // ui_view_outputs copies each field to its slot.
    logic_output_t o;
    memset(&o, 0, sizeof(o));
    view_t v;
    ui_view_init(&v, SLOP_ID_CONTROLLER);
    assert(v.ota_pct == UI_OTA_IDLE);
#define T_SET(name, type) o.name = 1;
    LOGIC_OUTPUT_FIELDS(T_SET)
#undef T_SET
    ui_view_outputs(&v, &o);
    for (int i = 0; i < UI_OUT_COUNT; i++) {
        assert(v.out[i] == 1);
    }
    char buf[16];
    ui_fmt_out(buf, sizeof(buf), 0, 1);
    assert(strcmp(buf, ui_out_kind(0) == UI_OUT_BOOL ? "true" : "1") == 0);
}

static void test_modes(void)
{
    int n = 0;
#define T_CHECK(c, name)                                       \
    assert(strcmp(ui_mode_name(LOGIC_MODE_##c), name) == 0);   \
    n++;
    LOGIC_MODE_NAMES(T_CHECK)
#undef T_CHECK
    assert(n == UI_MODE_COUNT);
    assert(strcmp(ui_mode_name(200), "?") == 0);
}

static void test_peers(void)
{
    // The peers are the B1 system table without this board, in table order.
    size_t n_all;
    const uint8_t *all = slop_node_ids(&n_all);
    uint8_t ids[UI_PEER_COUNT];
    size_t n = ui_peers(SLOP_ID_CONTROLLER, ids);
    assert(n == n_all - 1 && n == UI_PEER_COUNT);
    for (size_t i = 0, k = 0; i < n_all; i++) {
        if (all[i] != SLOP_ID_CONTROLLER) {
            assert(ids[k++] == all[i]);
        }
    }
    // Each peer the logic tracks has a <name>_fresh output, found by name, not by hand.
    for (size_t i = 0; i < n; i++) {
        char want[32];
        snprintf(want, sizeof(want), "%s_fresh", slop_id_name(ids[i]));
        assert(ui_fresh_field(ids[i]) == ui_out_find(want));
    }
    assert(ui_fresh_field(SLOP_ID_CONTROLLER) == -1);
}

static logic_output_t ctrl_step(logic_state_t *s, int32_t now_ms, int tank, int cistern)
{
    logic_input_t in = {.now_ms = now_ms};
    if (tank >= 0) {
        in.tank_msg = true;
        in.tank = tank;
    }
    if (cistern >= 0) {
        in.cistern_msg = true;
        in.cistern = cistern;
    }
    logic_output_t out;
    logic_step(s, &in, &out);
    return out;
}

// Feed a LEVEL into the view the way main.c does, then the logic's outputs.
static void level(view_t *v, uint8_t id, uint16_t value)
{
    v->level[id] = value;
    v->level_n[id]++;
}

// The badge must agree with the generated logic: STALE exactly when the logic drops the pump
// for an old tank reading. Runs the real logic.c; the badge reads only its output.
static void test_reading_matches_logic(void)
{
    logic_state_t s;
    logic_init(&s);
    view_t v;
    ui_view_init(&v, SLOP_ID_CONTROLLER);
    logic_output_t out = ctrl_step(&s, 0, -1, -1);
    ui_view_outputs(&v, &out);
    assert(ui_reading(&v, SLOP_ID_TANK) == UI_READING_NO_DATA);

    out = ctrl_step(&s, 100, -1, 800);
    level(&v, SLOP_ID_CISTERN, 800);
    ui_view_outputs(&v, &out);
    assert(!out.pump);
    assert(ui_reading(&v, SLOP_ID_TANK) == UI_READING_NO_DATA);
    assert(ui_reading(&v, SLOP_ID_CISTERN) == UI_READING_LIVE);

    out = ctrl_step(&s, 1000, 200, 800);
    level(&v, SLOP_ID_TANK, 200);
    assert(out.pump);
    for (int32_t now = 1100; now <= 5000; now += 100) {
        bool c = (now % 1000) == 0;
        out = ctrl_step(&s, now, -1, c ? 800 : -1);
        if (c) {
            level(&v, SLOP_ID_CISTERN, 800);
        }
        ui_view_outputs(&v, &out);
        ui_reading_t r = ui_reading(&v, SLOP_ID_TANK);
        assert(out.pump == (r == UI_READING_LIVE));
        // FRESH_MS of controller_v2.qnt: exactly 3000 ms old is still fresh.
        assert(r == (now - 1000 <= 3000 ? UI_READING_LIVE : UI_READING_STALE));
        assert(ui_reading(&v, SLOP_ID_CISTERN) == UI_READING_LIVE);
    }
    out = ctrl_step(&s, 5100, 200, -1);
    level(&v, SLOP_ID_TANK, 200);
    ui_view_outputs(&v, &out);
    assert(out.pump && ui_reading(&v, SLOP_ID_TANK) == UI_READING_LIVE);
    assert(strcmp(ui_reading_name(UI_READING_STALE), "STALE") == 0);
}

static ui_sev_t sev_of(const ui_fault_t *f, const char *label)
{
    for (int i = 0; i < UI_FAULT_ROWS; i++) {
        if (strcmp(f[i].label, label) == 0) {
            return f[i].sev;
        }
    }
    fprintf(stderr, "no fault row \"%s\"\n", label);
    assert(0);
    return UI_SEV_OK;
}

static void test_faults(void)
{
    ui_model_t m;
    memset(&m, 0, sizeof(m));
    view_t v;
    ui_view_init(&v, SLOP_ID_CONTROLLER);
    ui_fault_t f[UI_FAULT_ROWS];
    char sum[24];
    ui_sev_t worst;

    // Boot: radio down, no bench, no data.
    ui_model_note(&m, &v, S(1));
    assert(ui_faults(&m, S(1), f) == UI_FAULT_ROWS);
    assert(sev_of(f, "RADIO") == UI_SEV_FAULT);
    assert(sev_of(f, "BENCH LINK") == UI_SEV_FAULT);
    assert(sev_of(f, "TX") == UI_SEV_OK);
    assert(sev_of(f, "RELAY") == UI_SEV_WARN);
    assert(sev_of(f, "TANK LEVEL") == UI_SEV_WARN);
    assert(sev_of(f, "CISTERN LEVEL") == UI_SEV_WARN);
    ui_fault_summary(f, UI_FAULT_ROWS, sum, sizeof(sum), &worst);
    assert(worst == UI_SEV_FAULT && strcmp(sum, "2 FAULTS") == 0);

    // Everything healthy: radio up, bench known, fresh levels, relay follows.
    v.radio.radio = v.radio.bench = true;
    level(&v, SLOP_ID_TANK, 500);
    level(&v, SLOP_ID_CISTERN, 800);
#define T_SET(name, type) out.name = 1;
    logic_output_t out;
    memset(&out, 0, sizeof(out));
    LOGIC_OUTPUT_FIELDS(T_SET)
#undef T_SET
    ui_view_outputs(&v, &out);
    v.pump_cmd = true;
    v.pump_cmd_n = 1;
    ui_model_note(&m, &v, S(2));
    v.pump_state = true;
    v.pump_state_n = 1;
    ui_model_note(&m, &v, S(2) + MS(100));
    ui_faults(&m, S(2) + MS(200), f);
    ui_fault_summary(f, UI_FAULT_ROWS, sum, sizeof(sum), &worst);
    assert(worst == UI_SEV_OK && strcmp(sum, "ALL OK") == 0);

    // A tx failure is a fault for UI_TX_FAIL_WINDOW_US, then history.
    v.radio.tx_fail = 3;
    ui_model_note(&m, &v, S(3));
    ui_faults(&m, S(4), f);
    assert(sev_of(f, "TX") == UI_SEV_FAULT);
    ui_faults(&m, S(3) + UI_TX_FAIL_WINDOW_US + 1, f);
    assert(sev_of(f, "TX") == UI_SEV_OK);

    // The logic counts the tank stale: a fault row, from its output, not from a timer here.
    v.out[ui_fresh_field(SLOP_ID_TANK)] = 0;
    v.radio.bench = false;
    ui_model_note(&m, &v, S(5));
    ui_faults(&m, S(5), f);
    assert(sev_of(f, "TANK LEVEL") == UI_SEV_FAULT);
    assert(sev_of(f, "BENCH LINK") == UI_SEV_FAULT);
    assert(sev_of(f, "CISTERN LEVEL") == UI_SEV_OK);

    // The relay does not follow the command: a fault. Past the TX window, so it is the only one.
    int64_t t = S(3) + UI_TX_FAIL_WINDOW_US + S(1);
    v.radio.bench = true;
    v.out[ui_fresh_field(SLOP_ID_TANK)] = 1;
    v.pump_cmd = false;
    v.pump_cmd_n++;
    ui_model_note(&m, &v, t);
    v.pump_state_n++;  // still ON
    ui_model_note(&m, &v, t + S(2));
    ui_faults(&m, t + S(2), f);
    assert(sev_of(f, "RELAY") == UI_SEV_FAULT);
    ui_fault_summary(f, UI_FAULT_ROWS, sum, sizeof(sum), &worst);
    assert(worst == UI_SEV_FAULT && strcmp(sum, "1 FAULT") == 0);
}

static void test_seeded_view(void)
{
    // What ui.c draws before the glue's first ui_update: no OTA chip and no fault.
    ui_model_t m;
    memset(&m, 0, sizeof(m));
    ui_view_init(&m.v, SLOP_ID_CONTROLLER);
    assert(m.v.ota_pct == UI_OTA_IDLE && m.v.self == SLOP_ID_CONTROLLER);
    ui_fault_t f[UI_FAULT_ROWS];
    char sum[24];
    ui_sev_t worst;
    assert(ui_faults(&m, S(1), f) == UI_FAULT_ROWS);
    ui_fault_summary(f, UI_FAULT_ROWS, sum, sizeof(sum), &worst);
    assert(worst != UI_SEV_FAULT);
    for (int i = 0; i < UI_FAULT_ROWS; i++) {
        assert(f[i].sev != UI_SEV_FAULT);
    }
}

static void test_unknown_is_not_healthy(void)
{
    // Seen from the tank, the controller is a peer with no controller_fresh output: the
    // logic says nothing about its freshness, so the row warns instead of showing OK.
    assert(ui_fresh_field(SLOP_ID_CONTROLLER) == -1);
    ui_model_t m;
    memset(&m, 0, sizeof(m));
    view_t v;
    ui_view_init(&v, SLOP_ID_TANK);
    v.radio.radio = v.radio.bench = true;
    level(&v, SLOP_ID_CONTROLLER, 500);
    ui_model_note(&m, &v, S(1));
    assert(ui_reading(&m.v, SLOP_ID_CONTROLLER) == UI_READING_UNKNOWN);
    ui_fault_t f[UI_FAULT_ROWS];
    ui_faults(&m, S(1), f);
    assert(sev_of(f, "CONTROLLER LEVEL") == UI_SEV_WARN);
}

static void test_ota(void)
{
    // OTA is inert until B8 fills it: the view starts idle and the model carries it through.
    ui_model_t m;
    memset(&m, 0, sizeof(m));
    view_t v;
    ui_view_init(&v, SLOP_ID_CONTROLLER);
    ui_model_note(&m, &v, S(1));
    assert(m.v.ota_pct == UI_OTA_IDLE);
    v.ota_pct = 42;
    ui_model_note(&m, &v, S(2));
    assert(m.v.ota_pct == 42);
}

int main(void)
{
    test_fresh();
    test_note();
    test_fmt_dur();
    test_verdict_no_data();
    test_verdict_stale();
    test_verdict_waiting_then_mismatch();
    test_verdict_mismatch_starts_at_relay_change();
    test_verdict_follows_needs_post_command_state();
    test_verdict_follows_after_relay_catches_up();
    test_verdict_command_flip_restarts_debounce();
    test_verdict_stale_then_mismatch_skips_waiting();
    test_verdict_any_nonzero_is_on();
    test_verdict_names();
    test_fields();
    test_modes();
    test_peers();
    test_reading_matches_logic();
    test_faults();
    test_seeded_view();
    test_unknown_is_not_healthy();
    test_ota();
    printf("test_ui_logic: all tests passed (%d outputs%s, %d modes%s, %d peers)\n", UI_OUT_COUNT,
#ifdef UI_FIELDS_FALLBACK
           " from the ui_fields.h fallback",
#else
           " from logic.h",
#endif
           UI_MODE_COUNT,
#ifdef UI_MODES_FALLBACK
           " from the fallback",
#else
           " from logic.h",
#endif
           UI_PEER_COUNT);
    return 0;
}
