// Bench serial `@L` log format/parse and `@C` command dispatch (AGENTS.md, "Bench serial log").
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define BENCH_CMD_LINE_MAX 256
#define BENCH_PLANT_MAX    1000
#define BENCH_STR_MAX      32

typedef struct {
    char buf[BENCH_CMD_LINE_MAX];
    size_t len;
    bool overflow;
} bench_line_reader_t;

void bench_line_reader_init(bench_line_reader_t *r);

// Feed one serial byte. Returns 1 when a complete line is ready in r->buf, -1 on overflow at '\n', 0 otherwise.
int bench_line_feed(bench_line_reader_t *r, uint8_t ch);

typedef struct {
    bool (*on_plant)(void *ctx, int tank, int cistern);
    bool (*on_clear)(void *ctx);
    bool (*on_fault)(void *ctx, const char *kind, const char *node, bool on);
    bool (*on_relay)(void *ctx, int ch, bool on);
} bench_cmd_ops_t;

// Parse and dispatch a `@C ` line. Returns true when an ack (out_id, out_ok) must be sent.
bool bench_cmd_dispatch(const char *line, const bench_cmd_ops_t *ops, void *ctx,
                        uint32_t *out_id, bool *out_ok, bool *out_warn_no_id);

int bench_fmt_msg(char *out, size_t cap, int64_t t_ms, const char *src, const char *dst,
                  const char *type, uint8_t seq, uint16_t val, const char *act);
int bench_fmt_plant(char *out, size_t cap, int64_t t_ms, uint16_t tank, uint16_t cistern,
                    bool pump);
int bench_fmt_ack(char *out, size_t cap, int64_t t_ms, uint32_t id, bool ok);
int bench_fmt_relay(char *out, size_t cap, int64_t t_ms, int ch, bool on);
int bench_fmt_fault(char *out, size_t cap, int64_t t_ms, const char *kind, const char *node,
                    bool on);

typedef enum {
    BENCH_EV_MSG = 0,
    BENCH_EV_RELAY,
    BENCH_EV_PLANT,
    BENCH_EV_FAULT,
    BENCH_EV_ACK,
} bench_ev_kind_t;

typedef struct {
    bench_ev_kind_t kind;
    int64_t t;
    union {
        struct {
            char src[BENCH_STR_MAX];
            char dst[BENCH_STR_MAX];
            char type[BENCH_STR_MAX];
            uint8_t seq;
            uint16_t val;
            char act[BENCH_STR_MAX];
        } msg;
        struct {
            int ch;
            bool on;
        } relay;
        struct {
            uint16_t tank;
            uint16_t cistern;
            bool pump;
        } plant;
        struct {
            char kind[BENCH_STR_MAX];
            bool has_node;
            char node[BENCH_STR_MAX];
            bool on;
        } fault;
        struct {
            uint32_t id;
            bool ok;
        } ack;
    } u;
} bench_ev_t;

// Parse an `@L ` log line (after any leading free text) into out.
bool bench_parse_log_line(const char *line, bench_ev_t *out);
