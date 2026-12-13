// Tank node: the generated logic in components/logic on the shared sensor loop.
#include "logic.h"
#include "slop_sensor_logic.h"

void app_main(void)
{
    slop_sensor_run(SLOP_ID_TANK, &slop_sensor_logic);
}
