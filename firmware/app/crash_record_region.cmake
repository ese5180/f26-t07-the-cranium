#
# Where the application keeps its crash record across the restart, from 1.22.0 (src/own/crash_record.h):
# the board overlay's CRASH_RECORD region, 56 bytes. The application's build (CMakeLists.txt) checks
# that its overlay has the region here, and the bootloader's (sysbuild/mcuboot/golden/CMakeLists.txt)
# that MCUboot, which runs over that RAM before the application starts, leaves it alone. Moving it
# moves it in both.
#
set(CRASH_RECORD_START 0x2006ff80)
set(CRASH_RECORD_SIZE 56)
# Bytes kept free between the record and the end of MCUboot's heap, whose end marker is its last 8.
set(CRASH_RECORD_MARGIN 64)
