// Bench relays 1 to 8 on a TCA9554 I/O expander (issue 27).
//
// Pins (see .agents/skills/boards/SKILL.md): I2C SDA GPIO42, SCL GPIO41, TCA9554 at 0x20,
// relay n on expander pin P(n-1), high = on.
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#define RELAY_COUNT 8

// Bench wiring (its schematic is not in the repo yet). Relay 3 drives the pump. Relays 1 and
// 2 feed the 5 V of the tank and the cistern boards through their NC contacts: relay ON opens
// the feed and the node loses power. relays_init drives every relay OFF, so the pump is off
// and every node has power from boot (the fail-safe of quint/tank_pump/plant.qnt). Only the
// `power` fault drives relays 1 and 2; node code never does.
#define PUMP_RELAY          3
#define POWER_RELAY_TANK    1
#define POWER_RELAY_CISTERN 2

// Drive every relay OFF. Call first in app_main. On failure every later call returns an
// error and the rest of the bench keeps running. Safe to call again.
esp_err_t relays_init(void);

// True once relays_init succeeded.
bool relays_ready(void);

// Set relay ch (1..8). *changed, if not NULL, tells if the output changed. Prints the `@L`
// relay event on a change. Thread safe.
esp_err_t relays_set(int ch, bool on, bool *changed);

// Commanded state, bit n-1 = relay n.
uint8_t relays_mask(void);

// Read the expander input register: the electrical level of P0..P7, outputs included.
// It proves the expander pin state, not the relay contact.
esp_err_t relays_readback(uint8_t *pins);
