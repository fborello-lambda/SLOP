// Ids and message types of one system. This file holds the tank and pump demo.
//
// Another system brings its own table: define SLOP_SYSTEM_HEADER as the name of its
// header (see slop_msg.h), or edit this file. slop_msg.h builds the SLOP_ID_* and SLOP_MSG_* constants and
// the name lookups from these lists, so nothing else names a node.
//
// Ids come from slop.toml: each [[node]] id, and the [bench] id.
// The message types name the demo signals. They are part of the version 0 interface
// (AGENTS.md, "ESP-NOW network"). Change them only through an issue.
#pragma once

// X(CONST, id, "name"): every node that runs generated logic.
#define SLOP_SYSTEM_NODES(X)     \
    X(TANK, 1, "tank")           \
    X(CISTERN, 2, "cistern")     \
    X(CONTROLLER, 3, "controller")

// The bench: hub, plant model and faults. It runs no node logic.
#define SLOP_SYSTEM_BENCH_ID 4

// X(CONST, type, "NAME"): every message type.
#define SLOP_SYSTEM_TYPES(X)     \
    X(LEVEL, 1, "LEVEL")         \
    X(PUMP_CMD, 2, "PUMP_CMD")   \
    X(PUMP_STATE, 3, "PUMP_STATE") \
    X(HELLO, 4, "HELLO")         \
    X(STATE, 5, "STATE")         \
    X(SIM, 6, "SIM")

// Size of an array indexed by id: the largest id plus one. Index 0 is unused.
#define SLOP_ID_COUNT 5
