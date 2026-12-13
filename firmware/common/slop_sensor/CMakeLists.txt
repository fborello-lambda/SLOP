idf_component_register(SRCS "slop_sensor.c"
                       INCLUDE_DIRS "include"
                       REQUIRES slop_msg slop_node slop_boot slop_loop slop_ota)
