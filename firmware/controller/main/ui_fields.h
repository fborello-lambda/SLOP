// Output fields and mode names of the generated logic, as X-macros; fallback until logic.h emits them.
#pragma once

#include "logic.h"

// X(name, type): one row per logic_output_t field, in struct order. The generator (issue 10)
// will emit this in logic.h; until then this copy of controller_v2.qnt's Output stands in.
// ui_logic.c checks it against logic_output_t with sizeof and offsetof, so drift fails the build.
#ifndef LOGIC_OUTPUT_FIELDS
#define UI_FIELDS_FALLBACK 1
#define LOGIC_OUTPUT_FIELDS(X) \
    X(pump, bool)              \
    X(tank_fresh, bool)        \
    X(cistern_fresh, bool)
#endif

// X(CONST, "Name"): every variant of the mode type, in spec order. CONST is the LOGIC_MODE_
// suffix and "Name" the spelling in the spec. ui_logic.c checks each index against logic.h.
#ifndef LOGIC_MODE_NAMES
#define UI_MODES_FALLBACK 1
#define LOGIC_MODE_NAMES(X) \
    X(OFF, "Off")           \
    X(ON, "On")
#endif
