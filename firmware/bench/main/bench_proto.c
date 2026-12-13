#include "bench_proto.h"

#include <inttypes.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>

#define CMD_PREFIX "@C "
#define LOG_PREFIX "@L "
#define JSON_MAX_DEPTH 8

void bench_line_reader_init(bench_line_reader_t *r)
{
    if (r == NULL) {
        return;
    }
    r->len = 0;
    r->overflow = false;
    r->buf[0] = '\0';
}

int bench_line_feed(bench_line_reader_t *r, uint8_t ch)
{
    if (r == NULL) {
        return 0;
    }
    if (ch == '\n') {
        if (r->overflow) {
            r->len = 0;
            r->overflow = false;
            return -1;
        }
        if (r->len > 0 && r->buf[r->len - 1] == '\r') {
            r->len--;
        }
        r->buf[r->len] = '\0';
        r->len = 0;
        r->overflow = false;
        return 1;
    }
    if (!r->overflow) {
        if (r->len < BENCH_CMD_LINE_MAX - 1) {
            r->buf[r->len++] = (char)ch;
        } else {
            r->overflow = true;
        }
    }
    return 0;
}

static int fmt_done(int n, size_t cap)
{
    if (n < 0 || (size_t)n >= cap) {
        return -1;
    }
    return n;
}

int bench_fmt_msg(char *out, size_t cap, int64_t t_ms, const char *src, const char *dst,
                  const char *type, uint8_t seq, uint16_t val, const char *act)
{
    if (out == NULL || cap == 0 || src == NULL || dst == NULL || type == NULL || act == NULL) {
        return -1;
    }
    int n = snprintf(
        out, cap,
        "@L {\"t\":%" PRId64 ",\"ev\":\"msg\",\"src\":\"%s\",\"dst\":\"%s\","
        "\"type\":\"%s\",\"seq\":%u,\"val\":%u,\"act\":\"%s\"}",
        t_ms, src, dst, type, (unsigned)seq, (unsigned)val, act);
    return fmt_done(n, cap);
}

int bench_fmt_plant(char *out, size_t cap, int64_t t_ms, uint16_t tank, uint16_t cistern,
                    bool pump)
{
    if (out == NULL || cap == 0) {
        return -1;
    }
    int n = snprintf(
        out, cap,
        "@L {\"t\":%" PRId64 ",\"ev\":\"plant\",\"tank\":%u,\"cistern\":%u,\"pump\":%s}",
        t_ms, (unsigned)tank, (unsigned)cistern, pump ? "true" : "false");
    return fmt_done(n, cap);
}

int bench_fmt_ack(char *out, size_t cap, int64_t t_ms, uint32_t id, bool ok)
{
    if (out == NULL || cap == 0) {
        return -1;
    }
    int n = snprintf(out, cap,
                     "@L {\"t\":%" PRId64 ",\"ev\":\"ack\",\"id\":%" PRIu32 ",\"ok\":%s}",
                     t_ms, id, ok ? "true" : "false");
    return fmt_done(n, cap);
}

int bench_fmt_relay(char *out, size_t cap, int64_t t_ms, int ch, bool on)
{
    if (out == NULL || cap == 0) {
        return -1;
    }
    int n = snprintf(out, cap,
                     "@L {\"t\":%" PRId64 ",\"ev\":\"relay\",\"ch\":%d,\"on\":%s}",
                     t_ms, ch, on ? "true" : "false");
    return fmt_done(n, cap);
}

int bench_fmt_fault(char *out, size_t cap, int64_t t_ms, const char *kind, const char *node,
                    bool on)
{
    if (out == NULL || cap == 0 || kind == NULL) {
        return -1;
    }
    int n;
    if (node != NULL && node[0] != '\0') {
        n = snprintf(
            out, cap,
            "@L {\"t\":%" PRId64 ",\"ev\":\"fault\",\"kind\":\"%s\",\"node\":\"%s\",\"on\":%s}",
            t_ms, kind, node, on ? "true" : "false");
    } else {
        n = snprintf(out, cap,
                     "@L {\"t\":%" PRId64 ",\"ev\":\"fault\",\"kind\":\"%s\",\"on\":%s}",
                     t_ms, kind, on ? "true" : "false");
    }
    return fmt_done(n, cap);
}

static const char *skip_ws(const char *p)
{
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') {
        p++;
    }
    return p;
}

static int hex_val(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

static bool parse_hex4(const char *p, uint32_t *out)
{
    uint32_t v = 0;
    for (int i = 0; i < 4; i++) {
        int d = hex_val(p[i]);
        if (d < 0) {
            return false;
        }
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return true;
}

static void emit_byte(char *out, size_t cap, size_t *len, bool *trunc, uint8_t b)
{
    if (out == NULL || cap == 0) {
        return;
    }
    if (*len + 1 < cap) {
        out[(*len)++] = (char)b;
    } else {
        *trunc = true;
    }
}

static void emit_utf8(char *out, size_t cap, size_t *len, bool *trunc, uint32_t cp)
{
    if (cp == 0) {
        // Embedded NUL cannot be represented in a C string; mark truncated so exact matches fail.
        *trunc = true;
        return;
    }
    if (cp <= 0x7f) {
        emit_byte(out, cap, len, trunc, (uint8_t)cp);
    } else if (cp <= 0x7ff) {
        emit_byte(out, cap, len, trunc, (uint8_t)(0xc0 | (cp >> 6)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | (cp & 0x3f)));
    } else if (cp <= 0xffff) {
        emit_byte(out, cap, len, trunc, (uint8_t)(0xe0 | (cp >> 12)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | ((cp >> 6) & 0x3f)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | (cp & 0x3f)));
    } else {
        emit_byte(out, cap, len, trunc, (uint8_t)(0xf0 | (cp >> 18)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | ((cp >> 12) & 0x3f)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | ((cp >> 6) & 0x3f)));
        emit_byte(out, cap, len, trunc, (uint8_t)(0x80 | (cp & 0x3f)));
    }
}

static const char *parse_string(const char *p, char *out, size_t cap, bool *trunc)
{
    if (*p != '"') {
        return NULL;
    }
    p++;
    size_t len = 0;
    bool local_trunc = false;
    while (*p != '\0' && *p != '"') {
        unsigned char uc = (unsigned char)*p;
        if (uc < 0x20) {
            return NULL;
        }
        if (*p != '\\') {
            emit_byte(out, cap, &len, &local_trunc, uc);
            p++;
            continue;
        }
        p++;
        char esc = *p++;
        switch (esc) {
        case '"':
        case '\\':
        case '/':
            emit_byte(out, cap, &len, &local_trunc, (uint8_t)esc);
            break;
        case 'b': emit_byte(out, cap, &len, &local_trunc, '\b'); break;
        case 'f': emit_byte(out, cap, &len, &local_trunc, '\f'); break;
        case 'n': emit_byte(out, cap, &len, &local_trunc, '\n'); break;
        case 'r': emit_byte(out, cap, &len, &local_trunc, '\r'); break;
        case 't': emit_byte(out, cap, &len, &local_trunc, '\t'); break;
        case 'u': {
            uint32_t cp = 0;
            if (!parse_hex4(p, &cp)) {
                return NULL;
            }
            p += 4;
            if (cp >= 0xd800 && cp <= 0xdbff) {
                uint32_t lo = 0;
                if (p[0] != '\\' || p[1] != 'u' || !parse_hex4(p + 2, &lo) ||
                    lo < 0xdc00 || lo > 0xdfff) {
                    return NULL;
                }
                p += 6;
                cp = 0x10000u + (((cp - 0xd800u) << 10) | (lo - 0xdc00u));
            } else if (cp >= 0xdc00 && cp <= 0xdfff) {
                return NULL;
            }
            emit_utf8(out, cap, &len, &local_trunc, cp);
            break;
        }
        default:
            return NULL;
        }
    }
    if (*p != '"') {
        return NULL;
    }
    if (out != NULL && cap > 0) {
        out[len] = '\0';
    }
    if (trunc != NULL) {
        *trunc = local_trunc;
    }
    return p + 1;
}

typedef enum {
    JVAL_INT = 0,
    JVAL_FLOAT,
    JVAL_STR,
    JVAL_BOOL,
    JVAL_NULL,
    JVAL_OTHER,
} jval_kind_t;

typedef struct {
    jval_kind_t kind;
    int64_t i64;
    bool b;
    char str[BENCH_STR_MAX];
    bool str_trunc;
} jval_t;

static const char *parse_number(const char *p, jval_t *v)
{
    bool neg = false;
    if (*p == '-') {
        neg = true;
        p++;
    }
    if (*p < '0' || *p > '9') {
        return NULL;
    }
    uint64_t acc = 0;
    bool overflow = false;
    if (*p == '0') {
        p++;
        if (*p >= '0' && *p <= '9') {
            return NULL;
        }
    } else {
        while (*p >= '0' && *p <= '9') {
            uint64_t d = (uint64_t)(*p - '0');
            uint64_t limit = neg ? ((uint64_t)INT64_MAX + 1ULL) : (uint64_t)INT64_MAX;
            if (acc > (limit - d) / 10ULL) {
                overflow = true;
            } else {
                acc = acc * 10ULL + d;
            }
            p++;
        }
    }
    bool is_float = false;
    if (*p == '.') {
        is_float = true;
        p++;
        if (*p < '0' || *p > '9') {
            return NULL;
        }
        while (*p >= '0' && *p <= '9') {
            p++;
        }
    }
    if (*p == 'e' || *p == 'E') {
        is_float = true;
        p++;
        if (*p == '+' || *p == '-') {
            p++;
        }
        if (*p < '0' || *p > '9') {
            return NULL;
        }
        while (*p >= '0' && *p <= '9') {
            p++;
        }
    }
    if (is_float || overflow) {
        v->kind = JVAL_FLOAT;
    } else {
        v->kind = JVAL_INT;
        if (neg) {
            v->i64 = (acc == (uint64_t)INT64_MAX + 1ULL) ? INT64_MIN : -(int64_t)acc;
        } else {
            v->i64 = (int64_t)acc;
        }
    }
    return p;
}

static const char *skip_json_value(const char *p, int depth);

static const char *skip_json_container(const char *p, char close_ch, bool is_obj, int depth)
{
    if (depth >= JSON_MAX_DEPTH) {
        return NULL;
    }
    p = skip_ws(p + 1);
    if (*p == close_ch) {
        return p + 1;
    }
    for (;;) {
        if (is_obj) {
            p = parse_string(p, NULL, 0, NULL);
            if (p == NULL) {
                return NULL;
            }
            p = skip_ws(p);
            if (*p != ':') {
                return NULL;
            }
            p = skip_ws(p + 1);
        }
        p = skip_json_value(p, depth + 1);
        if (p == NULL) {
            return NULL;
        }
        p = skip_ws(p);
        if (*p == close_ch) {
            return p + 1;
        }
        if (*p != ',') {
            return NULL;
        }
        p = skip_ws(p + 1);
    }
}

static const char *skip_json_value(const char *p, int depth)
{
    p = skip_ws(p);
    if (*p == '"') {
        return parse_string(p, NULL, 0, NULL);
    }
    if (*p == '{') {
        return skip_json_container(p, '}', true, depth);
    }
    if (*p == '[') {
        return skip_json_container(p, ']', false, depth);
    }
    if (strncmp(p, "true", 4) == 0) {
        return p + 4;
    }
    if (strncmp(p, "false", 5) == 0) {
        return p + 5;
    }
    if (strncmp(p, "null", 4) == 0) {
        return p + 4;
    }
    if (*p == '-' || (*p >= '0' && *p <= '9')) {
        jval_t tmp;
        return parse_number(p, &tmp);
    }
    return NULL;
}

static const char *parse_value(const char *p, jval_t *v)
{
    memset(v, 0, sizeof(*v));
    p = skip_ws(p);
    if (*p == '"') {
        v->kind = JVAL_STR;
        return parse_string(p, v->str, sizeof(v->str), &v->str_trunc);
    }
    if (strncmp(p, "true", 4) == 0) {
        v->kind = JVAL_BOOL;
        v->b = true;
        return p + 4;
    }
    if (strncmp(p, "false", 5) == 0) {
        v->kind = JVAL_BOOL;
        v->b = false;
        return p + 5;
    }
    if (strncmp(p, "null", 4) == 0) {
        v->kind = JVAL_NULL;
        return p + 4;
    }
    if (*p == '-' || (*p >= '0' && *p <= '9')) {
        return parse_number(p, v);
    }
    if (*p == '{' || *p == '[') {
        v->kind = JVAL_OTHER;
        return skip_json_value(p, 1);
    }
    return NULL;
}

typedef void (*obj_field_cb_t)(void *state, const char *key, const jval_t *v);

static bool parse_flat_object(const char *json, obj_field_cb_t on_field, void *state)
{
    const char *p = skip_ws(json);
    if (*p != '{') {
        return false;
    }
    p = skip_ws(p + 1);
    if (*p == '}') {
        return *skip_ws(p + 1) == '\0';
    }
    for (;;) {
        char key[BENCH_STR_MAX];
        bool key_trunc = false;
        p = parse_string(p, key, sizeof(key), &key_trunc);
        if (p == NULL) {
            return false;
        }
        p = skip_ws(p);
        if (*p != ':') {
            return false;
        }
        jval_t v;
        p = parse_value(p + 1, &v);
        if (p == NULL) {
            return false;
        }
        if (!key_trunc) {
            on_field(state, key, &v);
        }
        p = skip_ws(p);
        if (*p == '}') {
            return *skip_ws(p + 1) == '\0';
        }
        if (*p != ',') {
            return false;
        }
        p = skip_ws(p + 1);
    }
}

typedef struct {
    bool has_id;
    bool id_ok;
    uint32_t id;

    bool has_cmd;
    bool cmd_ok;
    char cmd[BENCH_STR_MAX];

    bool has_tank;
    bool tank_ok;
    int64_t tank;

    bool has_cistern;
    bool cistern_ok;
    int64_t cistern;

    bool has_kind;
    bool kind_ok;
    char kind[BENCH_STR_MAX];

    bool has_node;
    bool node_ok;
    char node[BENCH_STR_MAX];

    bool has_on;
    bool on_ok;
    bool on;

    bool has_ch;
    bool ch_ok;
    int64_t ch;
} cmd_fields_t;

static void copy_str_field(bool *has, bool *ok, char dst[BENCH_STR_MAX], const jval_t *v)
{
    *has = true;
    *ok = (v->kind == JVAL_STR && !v->str_trunc);
    if (*ok) {
        memcpy(dst, v->str, BENCH_STR_MAX);
    }
}

static void on_cmd_field(void *state, const char *key, const jval_t *v)
{
    cmd_fields_t *f = (cmd_fields_t *)state;
    if (strcmp(key, "id") == 0) {
        f->has_id = true;
        f->id_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= (int64_t)UINT32_MAX);
        if (f->id_ok) {
            f->id = (uint32_t)v->i64;
        }
    } else if (strcmp(key, "cmd") == 0) {
        copy_str_field(&f->has_cmd, &f->cmd_ok, f->cmd, v);
    } else if (strcmp(key, "tank") == 0) {
        f->has_tank = true;
        f->tank_ok = (v->kind == JVAL_INT);
        f->tank = v->i64;
    } else if (strcmp(key, "cistern") == 0) {
        f->has_cistern = true;
        f->cistern_ok = (v->kind == JVAL_INT);
        f->cistern = v->i64;
    } else if (strcmp(key, "kind") == 0) {
        copy_str_field(&f->has_kind, &f->kind_ok, f->kind, v);
    } else if (strcmp(key, "node") == 0) {
        copy_str_field(&f->has_node, &f->node_ok, f->node, v);
    } else if (strcmp(key, "on") == 0) {
        f->has_on = true;
        f->on_ok = (v->kind == JVAL_BOOL);
        f->on = v->b;
    } else if (strcmp(key, "ch") == 0) {
        f->has_ch = true;
        f->ch_ok = (v->kind == JVAL_INT);
        f->ch = v->i64;
    }
}

// Fallback for a line rejected as JSON: find `"id"`, spaces, `:`, spaces, digits in u32.
static bool scan_id(const char *line, uint32_t *id)
{
    const char *p = strstr(line, "\"id\"");
    if (p == NULL) {
        return false;
    }
    p += 4;
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    if (*p++ != ':') {
        return false;
    }
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    if (*p < '0' || *p > '9') {
        return false;
    }
    uint64_t v = 0;
    while (*p >= '0' && *p <= '9') {
        v = v * 10ULL + (uint64_t)(*p++ - '0');
        if (v > UINT32_MAX) {
            return false;
        }
    }
    if (*p == '.' || *p == 'e' || *p == 'E' ||
        (*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') || *p == '_') {
        return false;
    }
    *id = (uint32_t)v;
    return true;
}

bool bench_cmd_dispatch(const char *line, const bench_cmd_ops_t *ops, void *ctx,
                        uint32_t *out_id, bool *out_ok, bool *out_warn_no_id)
{
    if (out_id != NULL) *out_id = 0;
    if (out_ok != NULL) *out_ok = false;
    if (out_warn_no_id != NULL) *out_warn_no_id = false;

    if (line == NULL || strncmp(line, CMD_PREFIX, strlen(CMD_PREFIX)) != 0) {
        return false;
    }

    cmd_fields_t f;
    memset(&f, 0, sizeof(f));
    if (!parse_flat_object(line + strlen(CMD_PREFIX), on_cmd_field, &f)) {
        uint32_t fallback_id = 0;
        if (scan_id(line, &fallback_id)) {
            if (out_id != NULL) *out_id = fallback_id;
            if (out_ok != NULL) *out_ok = false;
            return true;
        }
        if (out_warn_no_id != NULL) *out_warn_no_id = true;
        return false;
    }

    if (!f.has_id || !f.id_ok) {
        if (out_warn_no_id != NULL) *out_warn_no_id = true;
        return false;
    }

    bool ok = false;
    if (f.has_cmd && f.cmd_ok) {
        if (strcmp(f.cmd, "plant") == 0) {
            if (f.has_tank && f.tank_ok && f.has_cistern && f.cistern_ok &&
                f.tank >= 0 && f.tank <= BENCH_PLANT_MAX &&
                f.cistern >= 0 && f.cistern <= BENCH_PLANT_MAX &&
                ops != NULL && ops->on_plant != NULL) {
                ok = ops->on_plant(ctx, (int)f.tank, (int)f.cistern);
            }
        } else if (strcmp(f.cmd, "clear") == 0) {
            if (ops != NULL && ops->on_clear != NULL) {
                ok = ops->on_clear(ctx);
            }
        } else if (strcmp(f.cmd, "fault") == 0) {
            if (f.has_kind && f.kind_ok && f.has_on && f.on_ok &&
                (!f.has_node || f.node_ok) &&
                ops != NULL && ops->on_fault != NULL) {
                ok = ops->on_fault(ctx, f.kind, f.has_node ? f.node : NULL, f.on);
            }
        } else if (strcmp(f.cmd, "relay") == 0) {
            if (f.has_ch && f.ch_ok && f.has_on && f.on_ok &&
                f.ch >= INT_MIN && f.ch <= INT_MAX &&
                ops != NULL && ops->on_relay != NULL) {
                ok = ops->on_relay(ctx, (int)f.ch, f.on);
            }
        }
    }

    if (out_id != NULL) *out_id = f.id;
    if (out_ok != NULL) *out_ok = ok;
    return true;
}

typedef struct {
    bool has_t, t_ok;
    int64_t t;

    bool has_ev, ev_ok;
    char ev[BENCH_STR_MAX];

    bool has_src, src_ok;
    char src[BENCH_STR_MAX];

    bool has_dst, dst_ok;
    char dst[BENCH_STR_MAX];

    bool has_type, type_ok;
    char type[BENCH_STR_MAX];

    bool has_seq, seq_ok;
    int64_t seq;

    bool has_val, val_ok;
    int64_t val;

    bool has_act, act_ok;
    char act[BENCH_STR_MAX];

    bool has_ch, ch_ok;
    int64_t ch;

    bool has_on, on_ok;
    bool on;

    bool has_tank, tank_ok;
    int64_t tank;

    bool has_cistern, cistern_ok;
    int64_t cistern;

    bool has_pump, pump_ok;
    bool pump;

    bool has_kind, kind_ok;
    char kind[BENCH_STR_MAX];

    bool has_node, node_ok;
    char node[BENCH_STR_MAX];

    bool has_id, id_ok;
    int64_t id;

    bool has_ok, ok_ok;
    bool ok;
} log_fields_t;

static void on_log_field(void *state, const char *key, const jval_t *v)
{
    log_fields_t *f = (log_fields_t *)state;
    if (strcmp(key, "t") == 0) {
        f->has_t = true;
        f->t_ok = (v->kind == JVAL_INT && v->i64 >= 0);
        f->t = v->i64;
    } else if (strcmp(key, "ev") == 0) {
        copy_str_field(&f->has_ev, &f->ev_ok, f->ev, v);
    } else if (strcmp(key, "src") == 0) {
        copy_str_field(&f->has_src, &f->src_ok, f->src, v);
    } else if (strcmp(key, "dst") == 0) {
        copy_str_field(&f->has_dst, &f->dst_ok, f->dst, v);
    } else if (strcmp(key, "type") == 0) {
        copy_str_field(&f->has_type, &f->type_ok, f->type, v);
    } else if (strcmp(key, "seq") == 0) {
        f->has_seq = true;
        f->seq_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= UINT8_MAX);
        f->seq = v->i64;
    } else if (strcmp(key, "val") == 0) {
        f->has_val = true;
        f->val_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= UINT16_MAX);
        f->val = v->i64;
    } else if (strcmp(key, "act") == 0) {
        copy_str_field(&f->has_act, &f->act_ok, f->act, v);
    } else if (strcmp(key, "ch") == 0) {
        f->has_ch = true;
        f->ch_ok = (v->kind == JVAL_INT && v->i64 >= 1 && v->i64 <= 8);
        f->ch = v->i64;
    } else if (strcmp(key, "on") == 0) {
        f->has_on = true;
        f->on_ok = (v->kind == JVAL_BOOL);
        f->on = v->b;
    } else if (strcmp(key, "tank") == 0) {
        f->has_tank = true;
        f->tank_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= BENCH_PLANT_MAX);
        f->tank = v->i64;
    } else if (strcmp(key, "cistern") == 0) {
        f->has_cistern = true;
        f->cistern_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= BENCH_PLANT_MAX);
        f->cistern = v->i64;
    } else if (strcmp(key, "pump") == 0) {
        f->has_pump = true;
        f->pump_ok = (v->kind == JVAL_BOOL);
        f->pump = v->b;
    } else if (strcmp(key, "kind") == 0) {
        copy_str_field(&f->has_kind, &f->kind_ok, f->kind, v);
    } else if (strcmp(key, "node") == 0) {
        copy_str_field(&f->has_node, &f->node_ok, f->node, v);
    } else if (strcmp(key, "id") == 0) {
        f->has_id = true;
        f->id_ok = (v->kind == JVAL_INT && v->i64 >= 0 && v->i64 <= (int64_t)UINT32_MAX);
        f->id = v->i64;
    } else if (strcmp(key, "ok") == 0) {
        f->has_ok = true;
        f->ok_ok = (v->kind == JVAL_BOOL);
        f->ok = v->b;
    }
}

static bool in_list(const char *s, const char *const *opts, size_t n)
{
    for (size_t i = 0; i < n; i++) {
        if (strcmp(s, opts[i]) == 0) {
            return true;
        }
    }
    return false;
}

static const char *rfind_prefix(const char *line, const char *prefix)
{
    const char *last = NULL;
    const char *p = line;
    size_t plen = strlen(prefix);
    while ((p = strstr(p, prefix)) != NULL) {
        last = p;
        p += plen;
    }
    return last;
}

bool bench_parse_log_line(const char *line, bench_ev_t *out)
{
    static const char *const ACTS[] = {"fwd", "drop", "delay", "dup", "reorder"};
    static const char *const FAULTS[] = {
        "node_down", "stuck_pump", "drop", "delay", "dup", "reorder", "power",
    };
    if (line == NULL || out == NULL) {
        return false;
    }
    const char *start = rfind_prefix(line, LOG_PREFIX);
    if (start == NULL) {
        return false;
    }
    log_fields_t f;
    memset(&f, 0, sizeof(f));
    if (!parse_flat_object(start + strlen(LOG_PREFIX), on_log_field, &f)) {
        return false;
    }
    if (!f.has_t || !f.t_ok || !f.has_ev || !f.ev_ok) {
        return false;
    }

    memset(out, 0, sizeof(*out));
    out->t = f.t;
    if (strcmp(f.ev, "msg") == 0) {
        if (!f.has_src || !f.src_ok || f.src[0] == '\0' ||
            !f.has_dst || !f.dst_ok || f.dst[0] == '\0' ||
            !f.has_type || !f.type_ok || f.type[0] == '\0' ||
            !f.has_seq || !f.seq_ok ||
            !f.has_val || !f.val_ok ||
            !f.has_act || !f.act_ok || !in_list(f.act, ACTS, sizeof(ACTS) / sizeof(ACTS[0]))) {
            return false;
        }
        out->kind = BENCH_EV_MSG;
        memcpy(out->u.msg.src, f.src, BENCH_STR_MAX);
        memcpy(out->u.msg.dst, f.dst, BENCH_STR_MAX);
        memcpy(out->u.msg.type, f.type, BENCH_STR_MAX);
        out->u.msg.seq = (uint8_t)f.seq;
        out->u.msg.val = (uint16_t)f.val;
        memcpy(out->u.msg.act, f.act, BENCH_STR_MAX);
        return true;
    }
    if (strcmp(f.ev, "relay") == 0) {
        if (!f.has_ch || !f.ch_ok || !f.has_on || !f.on_ok) {
            return false;
        }
        out->kind = BENCH_EV_RELAY;
        out->u.relay.ch = (int)f.ch;
        out->u.relay.on = f.on;
        return true;
    }
    if (strcmp(f.ev, "plant") == 0) {
        if (!f.has_tank || !f.tank_ok || !f.has_cistern || !f.cistern_ok ||
            !f.has_pump || !f.pump_ok) {
            return false;
        }
        out->kind = BENCH_EV_PLANT;
        out->u.plant.tank = (uint16_t)f.tank;
        out->u.plant.cistern = (uint16_t)f.cistern;
        out->u.plant.pump = f.pump;
        return true;
    }
    if (strcmp(f.ev, "fault") == 0) {
        if (!f.has_kind || !f.kind_ok ||
            !in_list(f.kind, FAULTS, sizeof(FAULTS) / sizeof(FAULTS[0])) ||
            !f.has_on || !f.on_ok ||
            (f.has_node && (!f.node_ok || f.node[0] == '\0'))) {
            return false;
        }
        out->kind = BENCH_EV_FAULT;
        memcpy(out->u.fault.kind, f.kind, BENCH_STR_MAX);
        out->u.fault.has_node = f.has_node;
        if (f.has_node) {
            memcpy(out->u.fault.node, f.node, BENCH_STR_MAX);
        }
        out->u.fault.on = f.on;
        return true;
    }
    if (strcmp(f.ev, "ack") == 0) {
        if (!f.has_id || !f.id_ok || !f.has_ok || !f.ok_ok) {
            return false;
        }
        out->kind = BENCH_EV_ACK;
        out->u.ack.id = (uint32_t)f.id;
        out->u.ack.ok = f.ok;
        return true;
    }
    return false;
}
