// A second system for the host test: one thermostat node with id 7 and the bench at 2.
// It proves that slop_msg.h takes its ids and names only from slop_system.h.
#pragma once

#define SLOP_SYSTEM_NODES(X) X(THERMOSTAT, 7, "thermostat")
#define SLOP_SYSTEM_BENCH_ID 2
#define SLOP_SYSTEM_TYPES(X) X(TEMP, 1, "TEMP") X(HEAT_CMD, 2, "HEAT_CMD") X(HELLO, 4, "HELLO")
#define SLOP_ID_COUNT 8
