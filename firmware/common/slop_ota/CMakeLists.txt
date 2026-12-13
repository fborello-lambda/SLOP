idf_component_register(SRCS "slop_ota.c" "slop_ota_frame.c" "slop_ota_session.c"
                       INCLUDE_DIRS "include"
                       REQUIRES app_update mbedtls esp_timer
                       PRIV_REQUIRES esp_driver_uart esp_driver_usb_serial_jtag)
