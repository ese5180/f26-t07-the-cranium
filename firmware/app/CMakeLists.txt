#
# Cranium firmware: application-core image (TF-M + non-secure application).
#
# Based on the nRF Connect SDK v3.4.0 sample samples/net/aws_iot
# (Copyright (c) 2020 Nordic Semiconductor ASA, LicenseRef-Nordic-5-Clause).
#

cmake_minimum_required(VERSION 3.20.0)

find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})
project(cranium_app)

# From 1.13.0 every signed image says what it is compatible with, in protected TLVs: the board type
# with tag 0xa1 and the flash layout with tag 0xa2 (Kconfig's CRANIUM_BOARD_TLV and
# CRANIUM_LAYOUT_TLV), and the diagnostics report says both too. They come from
# CONFIG_APP_BOARD_TYPE and CONFIG_APP_IMAGE_LAYOUT: an image without them, or with others in it, is
# not built. The image was signed with these arguments inside find_package() above, so this only
# stops what follows. That the layout number is the one of these partitions, sysbuild.cmake checks.
if(CONFIG_APP_BOARD_TYPE STREQUAL "")
  message(FATAL_ERROR "No board type for ${BOARD}${BOARD_QUALIFIERS}: give it one in APP_BOARD_TYPE "
                      "(firmware/app/Kconfig) and in docs/fleet.md")
endif()
if(NOT CONFIG_APP_IMAGE_LAYOUT GREATER 0)
  message(FATAL_ERROR "No flash layout for ${BOARD}${BOARD_QUALIFIERS}: give it a number in "
                      "APP_IMAGE_LAYOUT (firmware/app/Kconfig) and its partitions in "
                      "firmware/app/flash_layouts.json")
endif()
if(CONFIG_BOOTLOADER_MCUBOOT AND
   (NOT CONFIG_MCUBOOT_EXTRA_IMGTOOL_ARGS MATCHES "(^| )--custom-tlv 0xa1 ${CONFIG_APP_BOARD_TYPE}( |$)" OR
    NOT CONFIG_MCUBOOT_EXTRA_IMGTOOL_ARGS MATCHES "(^| )--custom-tlv 0xa2 ${CONFIG_APP_IMAGE_LAYOUT}( |$)"))
  message(FATAL_ERROR "The signed image has to carry its board type and flash layout: "
                      "CONFIG_MCUBOOT_EXTRA_IMGTOOL_ARGS must have --custom-tlv 0xa1 ${CONFIG_APP_BOARD_TYPE} "
                      "and --custom-tlv 0xa2 ${CONFIG_APP_IMAGE_LAYOUT}, and it is "
                      "\"${CONFIG_MCUBOOT_EXTRA_IMGTOOL_ARGS}\"")
endif()

target_sources(app PRIVATE
  src/main.c
  src/cloud/cloud.c
  src/cloud/command.c
  src/device.c
  src/diag.c
  src/factory.c
  src/health.c
  src/identity.c
  src/policy/join_policy.c
  src/net.c
  src/ota/ota.c
  src/ota/ota_job.c
  src/reset_cause.c
  src/store.c
  src/stuck.c
  src/policy/stuck_policy.c
  src/ui.c
  src/ota/version.c
)
# Golden image promotion (src/ota/golden_promote.h), with the record's format from the bootloader's
# own code, so that the two read the same bytes.
target_sources_ifdef(CONFIG_APP_GOLDEN_PROMOTE app PRIVATE
  src/ota/golden_promote.c
  src/policy/golden_job_policy.c
  sysbuild/mcuboot/golden/src/golden_record.c
)

# On every board: what a stored record of an update means after a restart, and what an image is
# compatible with (image_compat.h), for ota.c and bt_ota.c.
target_sources(app PRIVATE
  src/ota/image_compat.c
  src/ota/image_compat_slot.c
  src/ota/ota_outcome.c
)

target_sources_ifdef(CONFIG_APP_CONSOLE app PRIVATE
  src/console.c
  src/console_cmd.c
  src/console_parser.c
  src/console_stream.c
)

# Creating the device key for AWS IoT.
target_sources_ifdef(CONFIG_APP_CONSOLE app PRIVATE src/console_keys.c)

target_sources_ifdef(CONFIG_APP_BT_OTA app PRIVATE
  src/bt/bt_ota.c
  src/policy/bt_ota_policy.c
  src/bt/bt_status.c
)
target_sources_ifdef(CONFIG_APP_BT_OFFLINE app PRIVATE
  src/bt/bt_offline.c
  src/policy/bt_offline_policy.c
)
target_sources_ifdef(CONFIG_APP_BT_STATIC_PASSKEY app PRIVATE
  src/bt/bt_passkey.c
  src/policy/bt_passkey_policy.c
)

# MCUmgr's image header needs MCUboot's. A build for pairing only (CONFIG_APP_BT_PAIR_ONLY) has no MCUmgr.
if(CONFIG_APP_BT_OTA AND NOT CONFIG_APP_BT_PAIR_ONLY)
  target_link_libraries(app PRIVATE MCUBOOT_BOOTUTIL)
endif()

# Only bt_ota.conf turns Bluetooth on. Without the console APP_BT_OTA stays off, which Kconfig only
# warns about, and this would be an image with a Bluetooth host and nobody to read a passkey.
if(CONFIG_BT AND NOT CONFIG_APP_BT_OTA)
  message(FATAL_ERROR "Firmware update over Bluetooth needs the console: CONFIG_APP_CONSOLE is off")
endif()

# Bluetooth for pairing only (CONFIG_APP_BT_PAIR_ONLY, pi_delta_bt.conf): no MCUmgr in the image, so that
# nothing a phone sends can be a command or a piece of an upload. src/bt/bt_ota.c stops the build too.
if(CONFIG_APP_BT_PAIR_ONLY AND CONFIG_MCUMGR)
  message(FATAL_ERROR "CONFIG_APP_BT_PAIR_ONLY is Bluetooth with no firmware upload: CONFIG_MCUMGR "
                      "must be off as well, as pi_delta_bt.conf has it")
endif()
# A board wired to a Raspberry Pi has no room for firmware update over Bluetooth beside the Pi's updates:
# with MCUmgr the image had about 1 KB of flash left, and not the RAM for the heap that Wi-Fi and TLS need.
if(CONFIG_APP_PI_DELTA AND CONFIG_APP_BT_OTA AND NOT CONFIG_APP_BT_PAIR_ONLY)
  message(FATAL_ERROR "CONFIG_APP_PI_DELTA and firmware update over Bluetooth do not fit the flash and "
                      "the RAM together: a Pi build's Bluetooth is for pairing only "
                      "(CONFIG_APP_BT_PAIR_ONLY, pi_delta_bt.conf)")
endif()

target_sources_ifndef(CONFIG_APP_CONSOLE app PRIVATE src/log_discard.c)

# The driver's recovery would power the chip back up, so the timer under test would never fire.
target_sources_ifdef(CONFIG_APP_TEST_FAULT_WIFI_DEAD app PRIVATE src/fault_wifi.c)
target_sources_ifdef(CONFIG_APP_BOOT_DIARY app PRIVATE src/boot_diary.c)
# From 1.20.0: Raspberry Pi delta updates through the SD card, over the Pi's SPI link below (docs/pi-delta-update.md),
# and the Pi's own A/B updates with tryboot, one file through the same card and link (docs/pi-os-update.md).
target_sources_ifdef(CONFIG_APP_PI_DELTA app PRIVATE
  src/pi/pi_card.c
  src/pi/pi_card_disk.c
  src/pi/pi_delta.c
  src/pi/pi_delta_fmt.c
  src/pi/pi_delta_ota.c
  src/pi/pi_dlink.c
  src/pi/pi_http.c
  src/pi/pi_os.c
  src/pi/pi_sha256.c
  # A Pi OS update streamed from the server, with no SD card (APP_PI_OS_STREAM, pi_stream.h).
  src/pi/pi_stream.c
)
target_sources_ifdef(CONFIG_APP_CLOUD_EVENTS app PRIVATE src/cloud/cloud_events.c)
target_sources_ifdef(CONFIG_APP_LOCATION app PRIVATE src/cloud/location.c)
target_sources_ifdef(CONFIG_APP_SESSIONS app PRIVATE src/cloud/sessions.c)
if(CONFIG_APP_TEST_FAULT_WIFI_DEAD AND CONFIG_NRF_WIFI_RPU_RECOVERY)
  message(FATAL_ERROR "APP_TEST_FAULT_WIFI_DEAD needs -Dapp_CONFIG_NRF_WIFI_RPU_RECOVERY=n as well")
endif()

# Memfault, from 1.14.0 (docs/memfault.md), and from 1.22.4 only with memfault.conf and memfault.overlay
# (scripts/firmware/build.sh --memfault). The SDK looks for its three configuration files on the
# include path of each of its libraries, so this directory goes on every one. What it keeps across a
# reset has to be in the two memory regions of memfault.overlay, at the same address in every image;
# memfault.conf names them, and this stops a build that would put them anywhere else.
if(CONFIG_MEMFAULT)
  zephyr_include_directories(config)
endif()
target_sources_ifdef(CONFIG_APP_MEMFAULT app PRIVATE src/mflt/mflt.c src/mflt/mflt_link.c)
# From 1.22.4 the default build has our own instead, with no Memfault code (src/own/own.h).
target_sources_ifdef(CONFIG_APP_OWN_CRASH_RECORD app PRIVATE
  src/own/crash_record.c
  src/own/own_crash.c
)
target_sources_ifdef(CONFIG_APP_OWN_HEARTBEAT app PRIVATE
  src/own/heartbeat_line.c
  src/own/own_heartbeat.c
)
if(CONFIG_APP_MEMFAULT OR CONFIG_APP_OWN_HEARTBEAT)
  target_sources(app PRIVATE src/own/supply.c)
endif()
# Each of the two depends on other options (the boot diary, the board log, the record's region in the
# overlay, the fatal error path), so a change to one of those would leave it out of the image with the
# build still passing. An image without the Memfault SDK has both, or this stops it.
if(NOT CONFIG_MEMFAULT AND (NOT CONFIG_APP_OWN_CRASH_RECORD OR NOT CONFIG_APP_OWN_HEARTBEAT))
  message(FATAL_ERROR "An image without Memfault must have our own crash record and heartbeat line "
                      "(CONFIG_APP_OWN_CRASH_RECORD, CONFIG_APP_OWN_HEARTBEAT): one of the options they "
                      "depend on is off. See firmware/app/Kconfig and docs/memfault.md.")
endif()
# Zephyr's fault handlers clear CFSR, MMARVALID and BFARVALID with it, before the fatal error hook runs:
# src/own/own_crash.c's __wrap_z_arm_fault() keeps them first, as the Memfault SDK's
# CONFIG_MEMFAULT_CACHE_FAULT_REGS does in a build with Memfault, which has no crash record of ours.
if(CONFIG_APP_OWN_CRASH_RECORD)
  zephyr_ld_options(-Wl,--wrap=z_arm_fault)
endif()
# The record's region is where crash_record_region.cmake says, which the bootloader's build checks.
if(CONFIG_APP_OWN_CRASH_RECORD)
  include(${CMAKE_CURRENT_LIST_DIR}/crash_record_region.cmake)
  dt_nodelabel(crash_record_node NODELABEL sram0_ns_crash_record REQUIRED)
  dt_reg_addr(crash_record_address PATH ${crash_record_node})
  dt_reg_size(crash_record_bytes PATH ${crash_record_node})
  math(EXPR crash_record_address "${crash_record_address}")
  math(EXPR crash_record_want "${CRASH_RECORD_START}")
  if(NOT crash_record_address EQUAL crash_record_want OR NOT crash_record_bytes EQUAL CRASH_RECORD_SIZE)
    message(FATAL_ERROR "The crash record's region (sram0_ns_crash_record) must be the "
                        "${CRASH_RECORD_SIZE} bytes at ${CRASH_RECORD_START} of crash_record_region.cmake, "
                        "which the bootloader's build checks")
  endif()
endif()
if(CONFIG_APP_MEMFAULT AND
   (NOT CONFIG_MEMFAULT_RAM_BACKED_COREDUMP OR
    NOT CONFIG_MEMFAULT_RAM_BACKED_COREDUMP_REGION STREQUAL "MFLT_COREDUMP" OR
    NOT CONFIG_MEMFAULT_REBOOT_TRACKING_REGION STREQUAL "MFLT_REBOOT"))
  message(FATAL_ERROR "Memfault's coredump and reboot reason must be in the regions MFLT_COREDUMP "
                      "and MFLT_REBOOT of memfault.overlay: see memfault.conf")
endif()
# The board never talks to Memfault itself, and its image carries no project key.
if(CONFIG_APP_MEMFAULT AND (CONFIG_MEMFAULT_HTTP_ENABLE OR NOT CONFIG_MEMFAULT_NCS_PROJECT_KEY STREQUAL ""))
  message(FATAL_ERROR "The Memfault chunks go over AWS IoT: no HTTP client and no project key in the "
                      "image (CONFIG_MEMFAULT_HTTP_ENABLE, CONFIG_MEMFAULT_NCS_PROJECT_KEY)")
endif()

# The SPI link from the Raspberry Pi (docs/pi-link.md).
target_sources_ifdef(CONFIG_APP_PI_LINK app PRIVATE
  src/pi/pi_frame.c
  src/pi/pi_link.c
  src/pi/pi_rx.c
)

zephyr_linker_sources_ifdef(CONFIG_LOG SECTIONS src/log_backend_check.ld)

# The sources are grouped in folders under src/ (src/README.md); each folder is on the include path, so
# an #include names only the header.
target_include_directories(app PRIVATE
  src
  src/bt
  src/cloud
  src/mflt
  src/own
  src/ota
  src/pi
  src/policy
  sysbuild/mcuboot/golden/src
)
