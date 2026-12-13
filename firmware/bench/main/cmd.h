// `@C` command reader on the USB Serial/JTAG console (AGENTS.md, "Bench serial log").
#pragma once

#include "bench_proto.h"
#include "esp_err.h"

esp_err_t cmd_start(const bench_cmd_ops_t *ops, void *ctx);
