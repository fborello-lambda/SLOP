// Pure display logic of the controller screen. See ui_logic.h.

#include "ui_logic.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>

// The output table must be logic_output_t: same fields, types, order and size.
#define UI_X_MIRROR(name, type) type name;
typedef struct {
    LOGIC_OUTPUT_FIELDS(UI_X_MIRROR)
} ui_out_mirror_t;
_Static_assert(sizeof(ui_out_mirror_t) == sizeof(logic_output_t),
               "LOGIC_OUTPUT_FIELDS does not match logic_output_t: fix ui_fields.h");
#define UI_X_OFFSET(name, type)                                                        \
    _Static_assert(offsetof(ui_out_mirror_t, name) == offsetof(logic_output_t, name), \
                   "LOGIC_OUTPUT_FIELDS: " #name " moved in logic_output_t");          \
    _Static_assert(sizeof(((logic_output_t *)0)->name) == sizeof(type),                \
                   "LOGIC_OUTPUT_FIELDS: " #name " changed type in logic_output_t");
LOGIC_OUTPUT_FIELDS(UI_X_OFFSET)
_Static_assert(UI_OUT_COUNT <= UI_OUT_MAX, "more logic outputs than OUTPUTS rows in ui_layout.h");

// Each mode name must sit at the index of its LOGIC_MODE_ constant.
#define UI_X_MODE_IDX(c, name) UI_MODE_IDX_##c,
enum { LOGIC_MODE_NAMES(UI_X_MODE_IDX) };
#define UI_X_MODE_CHECK(c, name) \
    _Static_assert((int)LOGIC_MODE_##c == (int)UI_MODE_IDX_##c, "LOGIC_MODE_NAMES: " #c " out of order");
LOGIC_MODE_NAMES(UI_X_MODE_CHECK)

#define UI_X_NAME(name, type) #name,
static const char *const s_out_names[UI_OUT_COUNT] = {LOGIC_OUTPUT_FIELDS(UI_X_NAME)};
#define UI_X_MODE_NAME(c, name) name,
static const char *const s_mode_names[UI_MODE_COUNT] = {LOGIC_MODE_NAMES(UI_X_MODE_NAME)};

void ui_view_init(view_t *v, uint8_t self)
{
    memset(v, 0, sizeof(*v));
    v->self = self;
    v->ota_pct = UI_OTA_IDLE;
}

void ui_view_outputs(view_t *v, const logic_output_t *o)
{
    int i = 0;
#define UI_X_COPY(name, type) v->out[i++] = (int32_t)o->name;
    LOGIC_OUTPUT_FIELDS(UI_X_COPY)
#undef UI_X_COPY
}

const char *ui_out_name(int i)
{
    return i >= 0 && i < UI_OUT_COUNT ? s_out_names[i] : NULL;
}

ui_out_kind_t ui_out_kind(int i)
{
#define UI_X_KIND(name, type) _Generic(((logic_output_t *)0)->name, bool: UI_OUT_BOOL, default: UI_OUT_INT),
    static const ui_out_kind_t kinds[UI_OUT_COUNT] = {LOGIC_OUTPUT_FIELDS(UI_X_KIND)};
#undef UI_X_KIND
    return i >= 0 && i < UI_OUT_COUNT ? kinds[i] : UI_OUT_INT;
}

int ui_out_find(const char *name)
{
    for (int i = 0; i < UI_OUT_COUNT; i++) {
        if (strcmp(s_out_names[i], name) == 0) {
            return i;
        }
    }
    return -1;
}

void ui_fmt_out(char *buf, size_t n, int i, int32_t v)
{
    if (ui_out_kind(i) == UI_OUT_BOOL) {
        snprintf(buf, n, "%s", v ? "true" : "false");
    } else {
        snprintf(buf, n, "%ld", (long)v);
    }
}

const char *ui_mode_name(uint8_t state_id)
{
    return state_id < UI_MODE_COUNT ? s_mode_names[state_id] : "?";
}

size_t ui_peers(uint8_t self, uint8_t ids[UI_PEER_COUNT])
{
    size_t n_all, n = 0;
    const uint8_t *all = slop_node_ids(&n_all);
    for (size_t i = 0; i < n_all && n < UI_PEER_COUNT; i++) {
        if (all[i] != self) {
            ids[n++] = all[i];
        }
    }
    return n;
}

int ui_fresh_field(uint8_t id)
{
    char name[UI_NAME_MAX + 8];
    snprintf(name, sizeof(name), "%s_fresh", slop_id_name(id));
    return ui_out_find(name);
}

ui_reading_t ui_reading(const view_t *v, uint8_t id)
{
    if (id >= SLOP_ID_COUNT || v->level_n[id] == 0) {
        return UI_READING_NO_DATA;
    }
    int f = ui_fresh_field(id);
    if (f < 0) {
        return UI_READING_UNKNOWN;
    }
    return v->out[f] ? UI_READING_LIVE : UI_READING_STALE;
}

const char *ui_reading_name(ui_reading_t r)
{
    switch (r) {
    case UI_READING_NO_DATA:
        return "NO DATA";
    case UI_READING_LIVE:
        return "LIVE";
    case UI_READING_STALE:
        return "STALE";
    case UI_READING_UNKNOWN:
        return "-";
    }
    return "?";
}

void ui_sample_note(ui_sample_t *s, uint16_t value, int64_t now_us)
{
    int64_t t = now_us > 0 ? now_us : 1;  // 0 means "never"
    if (s->at_us == 0 || (s->value != 0) != (value != 0)) {
        s->changed_us = t;
    }
    s->value = value;
    s->at_us = t;
}

bool ui_fresh(int64_t now_us, const ui_sample_t *s)
{
    return s->at_us != 0 && now_us - s->at_us <= UI_STALE_US;
}

void ui_fmt_dur(char *buf, size_t n, int64_t us)
{
    int64_t ms = us / 1000;
    if (ms < 0) {
        ms = 0;
    }
    if (ms < 60 * 1000) {
        snprintf(buf, n, "%d.%d s", (int)(ms / 1000), (int)((ms % 1000) / 100));
    } else if (ms < 600 * 1000) {
        snprintf(buf, n, "%d s", (int)(ms / 1000));
    } else if (ms < 600 * 60 * 1000) {
        snprintf(buf, n, "%d min", (int)(ms / 60000));
    } else {
        int64_t h = ms / 3600000;
        snprintf(buf, n, "%d h", (int)(h > UI_DUR_MAX_H ? UI_DUR_MAX_H : h));
    }
}

ui_pump_verdict_t ui_pump_verdict(const ui_sample_t *cmd, const ui_sample_t *rel, int64_t now_us)
{
    if (cmd->at_us == 0 || rel->at_us == 0) {
        return UI_PUMP_NO_DATA;
    }
    if (!ui_fresh(now_us, rel)) {
        return UI_PUMP_STALE;
    }
    if ((cmd->value != 0) != (rel->value != 0)) {
        // The difference began with whichever side changed last.
        int64_t since = cmd->changed_us > rel->changed_us ? cmd->changed_us : rel->changed_us;
        return now_us - since > UI_MISMATCH_US ? UI_PUMP_MISMATCH : UI_PUMP_WAITING;
    }
    // Only a PUMP_STATE sent after the command changed proves the relay followed it.
    return rel->at_us > cmd->changed_us ? UI_PUMP_FOLLOWS : UI_PUMP_WAITING;
}

const char *ui_pump_verdict_name(ui_pump_verdict_t v)
{
    switch (v) {
    case UI_PUMP_NO_DATA:
        return "NO_DATA";
    case UI_PUMP_STALE:
        return "STALE";
    case UI_PUMP_WAITING:
        return "WAITING";
    case UI_PUMP_MISMATCH:
        return "MISMATCH";
    case UI_PUMP_FOLLOWS:
        return "FOLLOWS";
    }
    return "?";
}

const char *ui_pump_verdict_text(ui_pump_verdict_t v)
{
    switch (v) {
    case UI_PUMP_NO_DATA:
        return "NO RELAY DATA";
    case UI_PUMP_STALE:
        return "RELAY STATE STALE";
    case UI_PUMP_WAITING:
        return "WAITING FOR RELAY";
    case UI_PUMP_MISMATCH:
        return "RELAY DOES NOT FOLLOW";
    case UI_PUMP_FOLLOWS:
        return "RELAY FOLLOWS CMD";
    }
    return "?";
}

void ui_model_note(ui_model_t *m, const view_t *v, int64_t now_us)
{
    const view_t *o = &m->v;
    for (int id = 0; id < SLOP_ID_COUNT; id++) {
        if (v->level_n[id] != (m->have ? o->level_n[id] : 0)) {
            ui_sample_note(&m->level[id], v->level[id], now_us);
        }
    }
    if (v->pump_cmd_n != (m->have ? o->pump_cmd_n : 0)) {
        ui_sample_note(&m->pump_cmd, v->pump_cmd, now_us);
    }
    if (v->pump_state_n != (m->have ? o->pump_state_n : 0)) {
        ui_sample_note(&m->pump_state, v->pump_state, now_us);
    }
    if (v->radio.tx_fail > (m->have ? o->radio.tx_fail : 0)) {
        m->tx_fail_at_us = now_us > 0 ? now_us : 1;
    }
    m->v = *v;
    m->have = true;
}

static void row(ui_fault_t *f, ui_sev_t sev, const char *label, const char *detail)
{
    f->sev = sev;
    snprintf(f->label, sizeof(f->label), "%s", label);
    snprintf(f->detail, sizeof(f->detail), "%s", detail);
}

static void peer_row(ui_fault_t *f, const ui_model_t *m, uint8_t id, int64_t now_us)
{
    char label[sizeof(f->label)], d[16], detail[sizeof(f->detail)];
    const char *name = slop_id_name(id);
    size_t i = 0;
    for (; name[i] != '\0' && i < UI_NAME_MAX - 1; i++) {
        label[i] = (char)toupper((unsigned char)name[i]);
    }
    snprintf(label + i, sizeof(label) - i, " LEVEL");
    ui_fmt_dur(d, sizeof(d), now_us - m->level[id].at_us);
    switch (ui_reading(&m->v, id)) {
    case UI_READING_NO_DATA:
        row(f, UI_SEV_WARN, label, "no LEVEL received yet");
        return;
    case UI_READING_STALE:
        snprintf(detail, sizeof(detail), "logic counts it stale, last %s ago", d);
        row(f, UI_SEV_FAULT, label, detail);
        return;
    case UI_READING_LIVE:
        snprintf(detail, sizeof(detail), "fresh, last %s ago", d);
        row(f, UI_SEV_OK, label, detail);
        return;
    case UI_READING_UNKNOWN:
        snprintf(detail, sizeof(detail), "last %s ago, no fresh output", d);
        row(f, UI_SEV_WARN, label, detail);
        return;
    }
}

size_t ui_faults(const ui_model_t *m, int64_t now_us, ui_fault_t out[UI_FAULT_ROWS])
{
    const ui_radio_t *r = &m->v.radio;
    char d[48], t[16];
    size_t n = 0;
    if (!m->have) {  // no view from the glue yet: say nothing is known, not that it failed
        row(&out[n++], UI_SEV_WARN, "RADIO", "waiting for the first view");
        row(&out[n++], UI_SEV_WARN, "BENCH LINK", "waiting for the first view");
    } else {
        row(&out[n++], r->radio ? UI_SEV_OK : UI_SEV_FAULT, "RADIO",
            r->radio ? "ESP-NOW up" : "ESP-NOW down, retrying");
        row(&out[n++], r->bench ? UI_SEV_OK : UI_SEV_FAULT, "BENCH LINK",
            r->bench ? "bench heard" : "no bench frame for 10 s");
    }
    if (m->tx_fail_at_us != 0 && now_us - m->tx_fail_at_us <= UI_TX_FAIL_WINDOW_US) {
        ui_fmt_dur(t, sizeof(t), now_us - m->tx_fail_at_us);
        snprintf(d, sizeof(d), "%lu failed, last %s ago", (unsigned long)r->tx_fail, t);
        row(&out[n++], UI_SEV_FAULT, "TX", d);
    } else {
        snprintf(d, sizeof(d), "%lu failed in all", (unsigned long)r->tx_fail);
        row(&out[n++], UI_SEV_OK, "TX", d);
    }
    ui_pump_verdict_t pv = ui_pump_verdict(&m->pump_cmd, &m->pump_state, now_us);
    ui_sev_t ps = pv == UI_PUMP_MISMATCH                          ? UI_SEV_FAULT
                  : pv == UI_PUMP_STALE || pv == UI_PUMP_NO_DATA ? UI_SEV_WARN
                                                                  : UI_SEV_OK;
    row(&out[n++], ps, "RELAY", ui_pump_verdict_text(pv));
    uint8_t ids[UI_PEER_COUNT];
    size_t np = ui_peers(m->v.self, ids);
    for (size_t i = 0; i < np; i++) {
        peer_row(&out[n++], m, ids[i], now_us);
    }
    for (; n < UI_FAULT_ROWS; n++) {
        row(&out[n], UI_SEV_OK, "-", "");  // self missing from the table: a spare row
    }
    return n;
}

const char *ui_sev_name(ui_sev_t s)
{
    return s == UI_SEV_FAULT ? "FAULT" : s == UI_SEV_WARN ? "WARN" : "OK";
}

void ui_fault_summary(const ui_fault_t *f, size_t n, char *buf, size_t len, ui_sev_t *worst)
{
    unsigned faults = 0, warns = 0;
    for (size_t i = 0; i < n; i++) {
        faults += f[i].sev == UI_SEV_FAULT;
        warns += f[i].sev == UI_SEV_WARN;
    }
    if (faults > 0) {
        snprintf(buf, len, "%u FAULT%s", faults, faults == 1 ? "" : "S");
        *worst = UI_SEV_FAULT;
    } else if (warns > 0) {
        snprintf(buf, len, "%u WARNING%s", warns, warns == 1 ? "" : "S");
        *worst = UI_SEV_WARN;
    } else {
        snprintf(buf, len, "ALL OK");
        *worst = UI_SEV_OK;
    }
}
