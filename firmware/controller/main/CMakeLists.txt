idf_component_register(SRCS "main.c" "board_lcd.c" "ui.c" "lv_mem_psram.c"
                       REQUIRES logic slop_msg slop_node slop_boot slop_loop esp_timer
                                esp_lcd esp_driver_i2c esp_driver_gpio esp_psram
                       # Keep lv_malloc_core and friends: nothing in main calls them.
                       WHOLE_ARCHIVE)

# LVGL prints int32_t with %d in a few places.
idf_component_get_property(lvgl_lib lvgl__lvgl COMPONENT_LIB)
target_compile_options(${lvgl_lib} PRIVATE -Wno-format)
