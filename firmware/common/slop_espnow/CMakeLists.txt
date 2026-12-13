idf_component_register(SRCS "slop_espnow.c"
                       INCLUDE_DIRS "include"
                       REQUIRES slop_msg esp_wifi esp_event esp_netif esp_timer)
