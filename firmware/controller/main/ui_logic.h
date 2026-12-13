// Pure display logic of the controller screen: view to text, badges and faults; no LVGL, no ESP-IDF.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "slop_msg.h"
#include "slop_seq.h"
#include "ui_fields.h"

// Display only (AGENTS.md rule 3): nothing here feeds back into PUMP_CMD.

// Output fields of the logic, from LOGIC_OUTPUT_FIELDS in ui_fields.h.
#define UI_X_COUNT(name, type) +1
#define UI_OUT_COUNT (0 LOGIC_OUTPUT_FIELDS(UI_X_COUNT))
#define UI_MODE_COUNT (0 LOGIC_MODE_NAMES(UI_X_COUNT))
#define UI_NODE_COUNT (0 SLOP_SYSTEM_NODES(UI_X_COUNT_3))
#define UI_X_COUNT_3(c, id, name) +1
#define UI_PEER_COUNT (UI_NODE_COUNT - 1)  // every node but the controller itself
#define UI_OUT_MAX 4                        // rows of the OUTPUTS list (ui_layout.h)
#define UI_NAME_MAX 16                      // longest field or node name, with the NUL

// Display-only thresholds for the relay verdict. They are not spec rules and decide nothing;
// the pump comes only from the generated logic. UI_STALE_US matches FRESH_MS (3000 ms) of the
// controller spec, so a PUMP_STATE ages out on screen like a LEVEL does in the logic.
// UI_MISMATCH_US is 1.5x the bench CMD_TIMEOUT_MS (1 s): within it a difference can be the
// relay catching up, or dropping out after a lost PUMP_CMD, so it shows as WAITING.
#define UI_STALE_US (3 * 1000 * 1000)
#define UI_MISMATCH_US (1500 * 1000)
#define UI_DUR_MAX_H 99999  // ui_fmt_dur clamps here (11 years), so its widest text is known
#define UI_TX_FAIL_WINDOW_US (10 * 1000 * 1000)  // a tx failure this recent is a fault
#define UI_OTA_IDLE (-1)

// Radio counters the glue copies from slop_node_stats and slop_node.
typedef struct {
    bool radio;           // slop_node_radio_ready
    bool bench;           // slop_node_bench_known
    bool bench_mac_known;
    uint8_t bench_mac[6];
    int8_t rssi;          // dBm of the newest bench frame, 0 = none yet
    uint32_t tx_ok, tx_fail, rx_foreign, bench_learned, hello_rx, hello_missed;
} ui_radio_t;

// What the screen shows. The glue fills it from logic outputs and received frames only.
typedef struct {
    uint8_t self;                     // SLOP_ID_ of this board: not a peer
    uint8_t state_id;                 // logic_state_id
    int32_t out[UI_OUT_COUNT];        // logic_output_t, in LOGIC_OUTPUT_FIELDS order
    uint32_t steps;                   // logic_step calls since boot
    uint16_t level[SLOP_ID_COUNT];    // newest LEVEL value per source id, permille
    uint32_t level_n[SLOP_ID_COUNT];  // LEVEL frames per source id, 0 = none yet
    slop_seq_t seq[SLOP_ID_COUNT];    // LEVEL seq tracking per source id
    bool pump_cmd;                    // newest PUMP_CMD that went out
    uint32_t pump_cmd_n;              // PUMP_CMD frames sent
    bool pump_state;                  // newest PUMP_STATE from the bench
    uint32_t pump_state_n;            // PUMP_STATE frames received
    ui_radio_t radio;
    int8_t ota_pct;                   // OTA progress 0..100, UI_OTA_IDLE when none runs
} view_t;

void ui_view_init(view_t *v, uint8_t self);
// Copy logic_output_t into v->out, field by field from LOGIC_OUTPUT_FIELDS.
void ui_view_outputs(view_t *v, const logic_output_t *o);

typedef enum { UI_OUT_BOOL, UI_OUT_INT } ui_out_kind_t;

const char *ui_out_name(int i);      // spec name of output field i, NULL out of range
ui_out_kind_t ui_out_kind(int i);
int ui_out_find(const char *name);   // index of the field, -1 when the logic has none
void ui_fmt_out(char *buf, size_t n, int i, int32_t v);  // "true", "false" or the number
const char *ui_mode_name(uint8_t state_id);              // spec name of the mode, "?" if unknown

// The nodes this board hears from: the system table without `self`. Returns the count.
size_t ui_peers(uint8_t self, uint8_t ids[UI_PEER_COUNT]);

typedef enum {
    UI_READING_NO_DATA,  // no LEVEL from this node yet
    UI_READING_LIVE,     // the logic's <node>_fresh output is true
    UI_READING_STALE,    // the logic's <node>_fresh output is false: it counts the reading lost
    UI_READING_UNKNOWN,  // the logic has no <node>_fresh output
} ui_reading_t;

// Index of the <node>_fresh output of node id, -1 when the logic has none.
int ui_fresh_field(uint8_t id);
ui_reading_t ui_reading(const view_t *v, uint8_t id);
const char *ui_reading_name(ui_reading_t r);  // "NO DATA", "LIVE", "STALE", "-"

typedef struct {
    uint16_t value;
    int64_t at_us;       // time of the newest update, 0 = never
    int64_t changed_us;  // time of the newest update that changed on/off
} ui_sample_t;

void ui_sample_note(ui_sample_t *s, uint16_t value, int64_t now_us);
bool ui_fresh(int64_t now_us, const ui_sample_t *s);  // exists and at most UI_STALE_US old
void ui_fmt_dur(char *buf, size_t n, int64_t us);     // "0.4 s", "75 s", "12 min"

typedef enum {
    UI_PUMP_NO_DATA,   // no command sent or no PUMP_STATE received yet
    UI_PUMP_STALE,     // newest PUMP_STATE older than UI_STALE_US
    UI_PUMP_WAITING,   // relay not confirmed yet, or a difference under UI_MISMATCH_US
    UI_PUMP_MISMATCH,  // command and relay differ for more than UI_MISMATCH_US
    UI_PUMP_FOLLOWS,   // fresh PUMP_STATE, newer than the last command change, same on/off
} ui_pump_verdict_t;

ui_pump_verdict_t ui_pump_verdict(const ui_sample_t *cmd, const ui_sample_t *rel, int64_t now_us);
const char *ui_pump_verdict_name(ui_pump_verdict_t v);
const char *ui_pump_verdict_text(ui_pump_verdict_t v);  // one line for the screen

// The view plus the times the screen saw each event. ui_model_note turns view counters into times.
typedef struct {
    view_t v;
    bool have;                          // false until the first view
    ui_sample_t level[SLOP_ID_COUNT];   // newest LEVEL per source id
    ui_sample_t pump_cmd, pump_state;
    int64_t tx_fail_at_us;              // when tx_fail last grew, 0 = never
} ui_model_t;

void ui_model_note(ui_model_t *m, const view_t *v, int64_t now_us);

typedef enum { UI_SEV_OK, UI_SEV_WARN, UI_SEV_FAULT } ui_sev_t;

typedef struct {
    ui_sev_t sev;
    char label[UI_NAME_MAX + 8];  // "RADIO", "BENCH LINK", "TANK LEVEL", ...
    char detail[48];
} ui_fault_t;

#define UI_FAULT_ROWS (4 + UI_PEER_COUNT)  // radio, bench, tx, relay, one per peer

// What the controller can infer from what reaches it. Returns UI_FAULT_ROWS rows.
size_t ui_faults(const ui_model_t *m, int64_t now_us, ui_fault_t out[UI_FAULT_ROWS]);
const char *ui_sev_name(ui_sev_t s);  // "OK", "WARN", "FAULT"
// Header summary: "ALL OK", "2 WARNINGS", "1 FAULT". The worst severity is in *worst.
void ui_fault_summary(const ui_fault_t *f, size_t n, char *buf, size_t len, ui_sev_t *worst);
