idf_component_register(SRCS "slop_sensor.c"
                       INCLUDE_DIRS "include"
                       REQUIRES slop_msg slop_espnow slop_node slop_boot esp_timer)
