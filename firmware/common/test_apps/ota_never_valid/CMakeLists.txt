# Proof for issue 23: an app that never marks itself valid is rolled back on the next reset,
# and while it waits its receiver refuses BEGIN with pending_verify. Send it with `slop ota`;
# it is a separate test app, so no node firmware carries a switch for this.
cmake_minimum_required(VERSION 3.16)
set(EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_LIST_DIR}/../../slop_ota")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(ota_never_valid)
