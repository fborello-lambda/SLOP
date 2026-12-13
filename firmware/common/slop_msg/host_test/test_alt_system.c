// Builds slop_msg.h against host_test/alt/thermostat_system.h, a system with other ids.
#include <stdio.h>
#include <string.h>

#include "slop_msg.h"

int main(void)
{
    size_t n = 0;
    const uint8_t *ids = slop_node_ids(&n);
    int ok = n == 1 && ids[0] == 7 && SLOP_ID_THERMOSTAT == 7 && SLOP_ID_BENCH == 2 &&
             slop_id_is_node(7) && !slop_id_is_node(1) && !slop_id_is_node(2) &&
             strcmp(slop_id_name(7), "thermostat") == 0 &&
             strcmp(slop_id_name(1), "unknown") == 0 &&
             slop_id_by_name("thermostat") == 7 && slop_id_by_name("tank") == 0 &&
             strcmp(slop_type_name(SLOP_MSG_HEAT_CMD), "HEAT_CMD") == 0 &&
             strcmp(slop_type_name(6), "UNKNOWN") == 0;
    if (!ok) {
        fprintf(stderr, "slop_msg alt system test: FAIL\n");
        return 1;
    }
    printf("slop_msg alt system test: ok\n");
    return 0;
}
