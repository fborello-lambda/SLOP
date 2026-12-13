// Serial OTA receiver on the console port (AGENTS.md, Interfaces, Serial OTA). Update path
// only: no safety decision, no fault, no test hook. The glue loop keeps running meanwhile.
#pragma once

// Install the console driver and start the receiver task. Call once, after slop_node_init.
void slop_ota_start(void);
