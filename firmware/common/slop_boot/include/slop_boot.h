// Boot facts of every SLOP board: reset reason, OTA slot and a boot count kept in NVS.
#pragma once

#include <stdint.h>

// Init NVS, count the boot and log one line. Never aborts: without NVS the count is 0.
void slop_boot_init(const char *board);

uint32_t slop_boot_count(void);
const char *slop_boot_reset_reason(void);

// Cancel a pending OTA rollback and print the `@O` valid line. Only the first call acts.
void slop_boot_mark_valid(void);
