# Proof for issue 17: a forced radio init error logs one line and the board keeps running.
cmake_minimum_required(VERSION 3.16)
set(EXTRA_COMPONENT_DIRS
    "${CMAKE_CURRENT_LIST_DIR}/../../slop_msg"
    "${CMAKE_CURRENT_LIST_DIR}/../../slop_boot"
    "${CMAKE_CURRENT_LIST_DIR}/../../slop_espnow"
    "${CMAKE_CURRENT_LIST_DIR}/../../slop_node")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(init_never_aborts)
