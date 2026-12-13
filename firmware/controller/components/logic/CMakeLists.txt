# Written by hand. slop gen writes logic.c and logic.h next to this file.
idf_component_register(SRCS "logic.c" INCLUDE_DIRS ".")
target_compile_options(${COMPONENT_LIB} PRIVATE -Wall -Wextra -Werror)
