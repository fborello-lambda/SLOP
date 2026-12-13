idf_component_register(SRCS "main.c" "cmd.c" "bench_proto.c" "faults.c" "sim.c"
                       REQUIRES plant slop_msg slop_espnow slop_boot esp_timer
                                esp_driver_usb_serial_jtag)
target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)
