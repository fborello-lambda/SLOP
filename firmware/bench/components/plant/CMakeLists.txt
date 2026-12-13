# Written by hand. slop gen writes plant.c and plant.h next to this file.
idf_component_register(SRCS "plant.c" INCLUDE_DIRS ".")
target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)
