idf_component_register(SRCS "slop_boot.c"
                       INCLUDE_DIRS "include"
                       REQUIRES nvs_flash app_update esp_system)
