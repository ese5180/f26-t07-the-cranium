# Tests for the parts of the firmware that take input from outside the device, such as the update
# client's job parser and the serial console, and for what it decides by itself, such as when it
# restarts. They are plain C with no hardware dependency, so they run on the build machine, with
# the address and undefined-behaviour sanitizers on:
#
#   make -C firmware/tests/host
#
# cJSON and the base64 library are taken from the nRF Connect SDK checkout (the same source
# the firmware uses), or from what firmware/tests/fetch-sdk-files.sh fetches of it.

ZEPHYR_BASE ?= $(error ZEPHYR_BASE is not set: run this from an nRF Connect SDK terminal)
CJSON_DIR ?= $(ZEPHYR_BASE)/../modules/lib/cjson
SRC := ../../app/src
BUILD := build
# Another checkout's firmware (SIM_SRC=<its root>, a worktree of a firmware pull request): its firmware/app in
# place of this one's, with this checkout's stubs, fakes and board simulator, built into build/<its folder>.
# `make -C firmware/tests/host sim SIM_SRC=<root>` runs the simulator's scenarios on that firmware, and
# `make -C firmware/tests/host SIM_SRC=<root>` these tests (docs/board-simulator.md, "Another branch's firmware").
ifdef SIM_SRC
SRC := $(abspath $(SIM_SRC))/firmware/app/src
BUILD := build/$(notdir $(abspath $(SIM_SRC)))
endif

CC ?= cc
SANITIZE := -fsanitize=address,undefined -fno-sanitize-recover=undefined
# The firmware's sources are in folders under src/, each on the include path, as in its CMakeLists.txt.
SRC_DIRS := $(SRC) $(addprefix $(SRC)/,bt cloud mflt ota policy)
CFLAGS := -std=c11 -O1 -g $(SANITIZE) $(addprefix -I,$(SRC_DIRS)) -Istubs -I$(CJSON_DIR)
WARNINGS := -Wall -Wextra -Werror

# What the console's code expects from Kconfig.
CONSOLE_DEFINES := -D_GNU_SOURCE -DCONFIG_APP_CONSOLE=1 -DCONFIG_APP_CLOUD_EVENTS=1 -DCONFIG_APP_LOG_LEVEL=0 \
	-DCONFIG_APP_THING_NAME_PREFIX=\"cranium-\" -DCONFIG_MQTT_HELPER_SEC_TAG=201 \
	-DCONFIG_APP_DOWNLOAD_SEC_TAG=202 -DCONFIG_MQTT_HELPER_PORT=8883 -DCONFIG_MQTT_KEEPALIVE=120 \
	-DCONFIG_APP_LOCATION=1 -DCONFIG_APP_SESSIONS=1 -DCONFIG_APP_BOARD_TYPE=\"nrf7002dk\" -DCONFIG_APP_IMAGE_LAYOUT=1
CONSOLE_SOURCES := $(SRC)/console_cmd.c $(SRC)/console_parser.c $(SRC)/console_stream.c \
	$(SRC)/device.c $(SRC)/factory.c $(SRC)/identity.c $(SRC)/ota/version.c $(SRC)/cloud/sessions.c console_fakes.c
CONSOLE_HEADERS := $(wildcard $(addsuffix /*.h,$(SRC_DIRS))) console_fakes.h

.PHONY: test clean
test: $(BUILD)/host_tests $(BUILD)/console_tests $(BUILD)/console_output_tests $(BUILD)/app_tests $(BUILD)/console_sim \
		$(BUILD)/ui_tests $(BUILD)/golden_policy_tests $(BUILD)/bt_ota_policy_tests $(BUILD)/bt_status_tests \
		$(BUILD)/bt_ota_tests $(BUILD)/ota_bt_tests $(BUILD)/ota_bt_no_consent_tests $(BUILD)/ota_bt_no_confirm_tests \
		$(BUILD)/console_bt_tests $(BUILD)/app_bt_tests $(BUILD)/ui_bt_tests \
		$(BUILD)/stuck_policy_tests $(BUILD)/join_policy_tests $(BUILD)/console_fault_tests \
		$(BUILD)/fault_wifi_tests $(BUILD)/fault_wifi_command_tests $(BUILD)/app_fault_tests \
		$(BUILD)/console_sim_fault $(BUILD)/cloud_tests $(BUILD)/cloud_events_tests \
		$(BUILD)/command_tests $(BUILD)/location_tests $(BUILD)/location_bt_tests $(BUILD)/image_compat_tests \
		$(BUILD)/command_mflt_tests $(BUILD)/mflt_link_tests $(BUILD)/reset_cause_tests \
		$(BUILD)/bt_passkey_policy_tests $(BUILD)/bt_passkey_tests $(BUILD)/bt_ota_passkey_tests \
		$(BUILD)/console_bt_offline_tests $(BUILD)/sessions_tests $(BUILD)/bt_offline_tests $(BUILD)/golden_record_tests \
		$(BUILD)/golden_promote_tests $(BUILD)/golden_promote_bt_tests \
		$(BUILD)/board_sim
	./$(BUILD)/host_tests
	./$(BUILD)/console_tests
	./$(BUILD)/console_output_tests
	./$(BUILD)/app_tests
	./$(BUILD)/ui_tests
	./$(BUILD)/golden_policy_tests
	./$(BUILD)/golden_record_tests
	./$(BUILD)/golden_promote_tests
	./$(BUILD)/golden_promote_bt_tests
	./$(BUILD)/bt_ota_policy_tests
	./$(BUILD)/bt_status_tests
	./$(BUILD)/bt_offline_tests
	./$(BUILD)/bt_ota_tests
	./$(BUILD)/ota_bt_tests
	./$(BUILD)/ota_bt_no_consent_tests
	./$(BUILD)/ota_bt_no_confirm_tests
	./$(BUILD)/console_bt_tests
	./$(BUILD)/app_bt_tests
	./$(BUILD)/ui_bt_tests
	./$(BUILD)/stuck_policy_tests
	./$(BUILD)/join_policy_tests
	./$(BUILD)/console_fault_tests
	./$(BUILD)/fault_wifi_tests
	./$(BUILD)/fault_wifi_command_tests
	./$(BUILD)/app_fault_tests
	./$(BUILD)/cloud_tests
	./$(BUILD)/cloud_events_tests
	./$(BUILD)/command_tests
	./$(BUILD)/location_tests
	./$(BUILD)/location_bt_tests
	./$(BUILD)/image_compat_tests
	./$(BUILD)/command_mflt_tests
	./$(BUILD)/mflt_link_tests
	./$(BUILD)/reset_cause_tests
	./$(BUILD)/bt_passkey_policy_tests
	./$(BUILD)/bt_passkey_tests
	./$(BUILD)/bt_ota_passkey_tests
	./$(BUILD)/console_bt_offline_tests
	./$(BUILD)/sessions_tests

$(BUILD)/cJSON.o: $(CJSON_DIR)/cJSON.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/base64.o: $(ZEPHYR_BASE)/lib/utils/base64.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

# The listening sessions' JSON and times (src/cloud/sessions.c): what is refused, what is escaped, the
# dates, and that nothing is written past the buffer. It needs nothing but the C library and a fake publish.
$(BUILD)/sessions_tests: test_sessions.c $(SRC)/cloud/sessions.c $(SRC)/cloud/sessions.h $(SRC)/cloud/cloud.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_sessions.c $(SRC)/cloud/sessions.c

$(BUILD)/host_tests: test_main.c $(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(BUILD)/cJSON.o
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ $^ -lm

$(BUILD)/console_tests: test_console.c $(CONSOLE_SOURCES) $(BUILD)/base64.o $(CONSOLE_HEADERS)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -o $@ $(filter %.c %.o,$^)

# console.c on a fake UART, and main.c and net.c on a fake network stack. These test files
# include the real source files, to get at what they keep static.
$(BUILD)/console_output_tests: test_console_output.c $(SRC)/console.c $(SRC)/console_parser.c $(SRC)/reset_cause.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -o $@ test_console_output.c $(SRC)/console_parser.c \
		$(SRC)/reset_cause.c

$(BUILD)/app_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -o $@ test_app.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c

# cloud.c, included by its test to get at the AWS IoT library's callback and the connection's work,
# against a fake of that library: what the console's MQTT command counts, and the topics it lists.
# With CONFIG_APP_MEMFAULT, as a board has it from 1.14.0: the memfault topic, what src/mflt/mflt.h is
# told, and a jobs reply read where it arrives, by the real job parser.
$(BUILD)/cloud_tests: test_cloud.c $(SRC)/cloud/cloud.c $(SRC)/cloud/cloud.h $(SRC)/app_events.h $(SRC)/identity.h \
		$(SRC)/cloud/cloud_events.h $(SRC)/cloud/command.h $(SRC)/cloud/location.h $(SRC)/mflt/mflt.h $(SRC)/mflt/mflt_link.h \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_job.h $(SRC)/ota/version.c stubs/net/aws_iot.h stubs/net/mqtt_helper.h stubs/zephyr/net/mqtt.h \
		stubs/zephyr/kernel.h $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_MQTT_HELPER_PAYLOAD_BUFFER_LEN=4096 \
		-DCONFIG_MQTT_HELPER_RX_TX_BUFFER_SIZE=512 -DCONFIG_APP_THING_NAME_PREFIX=\"cranium-\" \
		-DCONFIG_APP_MEMFAULT=1 -DCONFIG_APP_MEMFAULT_CHUNK_MAX=400 \
		-o $@ test_cloud.c $(SRC)/ota/ota_job.c $(SRC)/ota/version.c $(BUILD)/cJSON.o -lm

# The events for the console (src/cloud/cloud_events.c), included by its test to get at the ring and the
# connection's state, against fakes of the cloud, the main loop's queue and the Wi-Fi store: what is
# never sent, what is replaced, the JSON, the ring, the limit, and when a connection may have them.
$(BUILD)/cloud_events_tests: test_cloud_events.c $(SRC)/cloud/cloud_events.c $(SRC)/cloud/cloud_events.h $(SRC)/app_events.h \
		$(SRC)/cloud/cloud.h $(SRC)/net.h $(SRC)/boot_diary.h stubs/zephyr/kernel.h $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_CLOUD_EVENTS=1 -DCONFIG_APP_BOOT_DIARY=1 \
		-o $@ test_cloud_events.c $(BUILD)/cJSON.o -lm

# The console's commands (src/cloud/command.c), included by its test, against fakes of the main loop's queue,
# the LEDs, the reports and the location: reading a message strictly, hostile ones above all, and what
# each command does and answers.
# The second is a build with Memfault, from 1.14.0, against fakes of src/mflt/mflt.h: the memfault command,
# and the answers for its chunks, which go past the one command that waits.
COMMAND_DEPS := test_command.c $(SRC)/cloud/command.c $(SRC)/cloud/command.h $(SRC)/cloud/location.h $(SRC)/ui.h \
	$(SRC)/app_events.h $(SRC)/console.h $(SRC)/mflt/mflt.h stubs/zephyr/kernel.h
$(BUILD)/command_tests: $(COMMAND_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_CONSOLE=1 -DCONFIG_APP_LOCATION=1 \
		-o $@ test_command.c

$(BUILD)/command_mflt_tests: $(COMMAND_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_CONSOLE=1 -DCONFIG_APP_LOCATION=1 \
		-DCONFIG_APP_MEMFAULT=1 -o $@ test_command.c

# How Memfault chunks go to the cloud (src/mflt/mflt_link.c), from 1.14.0: in order, each after its
# answer, again after no answer, and their sizes. It needs nothing but the C library.
$(BUILD)/mflt_link_tests: test_mflt_link.c $(SRC)/mflt/mflt_link.c $(SRC)/mflt/mflt_link.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_mflt_link.c $(SRC)/mflt/mflt_link.c

# Why the last boot ended (src/reset_cause.c), from 1.14.0 read once and cleared once, included by
# its test against a fake of the register.
$(BUILD)/reset_cause_tests: test_reset_cause.c $(SRC)/reset_cause.c $(SRC)/reset_cause.h stubs/host_hw.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_reset_cause.c

# Location by Wi-Fi (src/cloud/location.c), included by its test, against fakes of the Wi-Fi stack's scan, the
# cloud, the update and the main loop's queue: what is kept, the JSON, when a scan happens and what holds
# one. The second has CONFIG_APP_BT_OTA on, for the Bluetooth window.
LOCATION_DEPS := test_location.c $(SRC)/cloud/location.c $(SRC)/cloud/location.h $(SRC)/cloud/cloud.h $(SRC)/ota/ota.h \
	$(SRC)/app_events.h $(SRC)/boot_diary.h $(SRC)/bt/bt_ota.h stubs/host_net.h stubs/zephyr/kernel.h $(BUILD)/cJSON.o
$(BUILD)/location_tests: $(LOCATION_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_LOCATION=1 -DCONFIG_APP_BOOT_DIARY=1 \
		-o $@ test_location.c $(BUILD)/cJSON.o -lm

$(BUILD)/location_bt_tests: $(LOCATION_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_LOCATION=1 -DCONFIG_APP_BOOT_DIARY=1 \
		$(BT_DEFINES) -o $@ test_location.c $(BUILD)/cJSON.o -lm

# What an image is compatible with (src/ota/image_compat.c and src/ota/image_compat_slot.c), against a fake slot
# in flash: good images, legacy ones, the wrong type or layout, and every kind of broken TLV area.
$(BUILD)/image_compat_tests: test_image_compat.c $(SRC)/ota/image_compat.c $(SRC)/ota/image_compat_slot.c \
		$(SRC)/ota/image_compat.h stubs/host_bt.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -o $@ test_image_compat.c

# ui.c, included by its test to get at its input callback and its timers.
$(BUILD)/ui_tests: test_ui.c $(SRC)/ui.c $(SRC)/ui.h $(SRC)/app_events.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -o $@ test_ui.c

# What the golden image's code in the bootloader decides, and the bootloader's check on serial
# recovery's image number. They need nothing but the C library and a stub of one MCUboot header.
GOLDEN_SRC := $(SRC)/../sysbuild/mcuboot/golden/src
$(BUILD)/golden_policy_tests: test_golden_policy.c $(GOLDEN_SRC)/golden_policy.c $(GOLDEN_SRC)/golden_policy.h \
		$(GOLDEN_SRC)/image_number_guard.c stubs/bootutil/boot_hooks.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -I$(GOLDEN_SRC) -o $@ test_golden_policy.c $(GOLDEN_SRC)/golden_policy.c \
		$(GOLDEN_SRC)/image_number_guard.c

# Golden image promotion: the record's format, the bootloader's decision and its state page, and the
# application's decision on a job and its job document.
$(BUILD)/golden_record_tests: test_golden_record.c $(GOLDEN_SRC)/golden_record.c $(GOLDEN_SRC)/golden_record.h \
		$(SRC)/policy/golden_job_policy.c $(SRC)/policy/golden_job_policy.h $(SRC)/ota/ota_job.c $(SRC)/ota/version.c \
		$(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -I$(GOLDEN_SRC) -o $@ test_golden_record.c $(GOLDEN_SRC)/golden_record.c \
		$(SRC)/policy/golden_job_policy.c $(SRC)/ota/ota_job.c $(SRC)/ota/version.c $(BUILD)/cJSON.o -lm

# Golden image promotion as the board takes it: src/ota/ota.c and src/ota/golden_promote.c together,
# on a fake of the two golden sectors of the external flash (stubs/golden), the bootloader and the cloud.
# The second is the same with CONFIG_APP_BT_OTA, as the nRF7002 DK ships: Bluetooth windows through
# ota.c's ota_bt_enter() and ota_bt_leave().
GOLDEN_PROMOTE_DEPS := test_golden_promote.c $(SRC)/ota/golden_promote.c $(SRC)/ota/golden_promote.h \
		$(SRC)/ota/ota.c $(SRC)/ota/ota.h $(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c \
		$(SRC)/ota/image_compat.c $(SRC)/policy/golden_job_policy.c $(GOLDEN_SRC)/golden_record.c \
		stubs/golden/zephyr/drivers/flash.h stubs/host_ota.h $(BUILD)/cJSON.o
GOLDEN_PROMOTE_SOURCES := test_golden_promote.c $(GOLDEN_SRC)/golden_record.c $(SRC)/policy/golden_job_policy.c \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(BUILD)/cJSON.o
$(BUILD)/golden_promote_tests: $(GOLDEN_PROMOTE_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -Istubs/golden -I$(GOLDEN_SRC) -o $@ $(GOLDEN_PROMOTE_SOURCES) -lm

$(BUILD)/golden_promote_bt_tests: $(GOLDEN_PROMOTE_DEPS) $(SRC)/bt/bt_ota.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) $(BT_DEFINES) -Istubs/golden -I$(GOLDEN_SRC) -o $@ \
		$(GOLDEN_PROMOTE_SOURCES) -lm

# Firmware update over Bluetooth: what it is allowed to do, then src/bt/bt_ota.c on a fake of the
# Bluetooth host, MCUmgr and the bootloader's API. The last three are the same tests as above
# with CONFIG_APP_BT_OTA on, which is off everywhere else, to show what it changes there.
BT_DEFINES := -DCONFIG_APP_BT_OTA=1
$(BUILD)/bt_ota_policy_tests: test_bt_ota_policy.c $(SRC)/policy/bt_ota_policy.c $(SRC)/policy/bt_ota_policy.h $(SRC)/ota/version.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_bt_ota_policy.c $(SRC)/policy/bt_ota_policy.c $(SRC)/ota/version.c

# The status characteristic, from 1.14.0: its payload, byte by byte, and what the policy decides for it.
# `build/bt_status_tests --print` gives the sample payload that the phone apps' tests parse.
$(BUILD)/bt_status_tests: test_bt_status.c $(SRC)/bt/bt_status.c $(SRC)/bt/bt_status.h $(SRC)/policy/bt_ota_policy.c \
		$(SRC)/policy/bt_ota_policy.h $(SRC)/ota/version.c
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_bt_status.c $(SRC)/bt/bt_status.c $(SRC)/policy/bt_ota_policy.c $(SRC)/ota/version.c

# The offline Bluetooth mode, from 1.19.0: its status payload, its one write, and the passkey draw.
# `build/bt_offline_tests --print` gives the sample payload that the phone apps' tests parse.
$(BUILD)/bt_offline_tests: test_bt_offline.c $(SRC)/policy/bt_offline_policy.c $(SRC)/policy/bt_offline_policy.h \
		$(SRC)/policy/bt_passkey_policy.c $(SRC)/policy/bt_passkey_policy.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_bt_offline.c $(SRC)/policy/bt_offline_policy.c $(SRC)/policy/bt_passkey_policy.c

# The board's own type and flash layout, for what image_compat.c compares an image with.
COMPAT_DEFINES := -DCONFIG_APP_BOARD_TYPE=\"nrf7002dk\" -DCONFIG_APP_IMAGE_LAYOUT=1
$(BUILD)/bt_ota_tests: test_bt_ota.c $(SRC)/bt/bt_ota.c $(SRC)/bt/bt_ota.h $(SRC)/policy/bt_ota_policy.c $(SRC)/policy/bt_ota_policy.h $(SRC)/bt/bt_status.c \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(SRC)/ota/image_compat.h stubs/host_bt.h \
		stubs/zephyr/kernel.h $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -o $@ test_bt_ota.c $(SRC)/policy/bt_ota_policy.c $(SRC)/bt/bt_status.c $(SRC)/ota/ota_job.c \
		$(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(BUILD)/cJSON.o -lm

# What it adds to ota.c, which is compiled for this and for nothing else here, and how a job goes
# through it. The first has CONFIG_APP_OTA_REQUIRE_USER_CONSENT on, and the second has it off, as a
# build gets it by default, so that a job starts with no button. The third is a test image that never
# confirms itself.
OTA_DEPS := test_ota_bt.c $(SRC)/ota/ota.c $(SRC)/ota/ota.h $(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c \
	$(SRC)/ota/image_compat.c $(SRC)/ota/image_compat.h stubs/host_ota.h stubs/host_bt.h $(BUILD)/cJSON.o
OTA_SOURCES := test_ota_bt.c $(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(BUILD)/cJSON.o -lm
$(BUILD)/ota_bt_tests: $(OTA_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -o $@ $(OTA_SOURCES)

$(BUILD)/ota_bt_no_consent_tests: $(OTA_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -DTEST_NO_CONSENT=1 -o $@ $(OTA_SOURCES)

$(BUILD)/ota_bt_no_confirm_tests: $(OTA_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -DCONFIG_APP_TEST_FAULT_NO_CONFIRM=1 -o $@ $(OTA_SOURCES)

$(BUILD)/console_bt_tests: test_console.c $(CONSOLE_SOURCES) $(BUILD)/base64.o $(CONSOLE_HEADERS)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(BT_DEFINES) -o $@ $(filter %.c %.o,$^)

$(BUILD)/app_bt_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(BT_DEFINES) -DCONFIG_APP_BT_STATIC_PASSKEY=1 -o $@ test_app.c \
		$(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c

$(BUILD)/ui_bt_tests: test_ui.c $(SRC)/ui.c $(SRC)/ui.h $(SRC)/app_events.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 $(BT_DEFINES) -o $@ test_ui.c

# A board's own passkey (CONFIG_APP_BT_STATIC_PASSKEY, which offline mode selects) and its policy.
PASSKEY_DEFINES := -DCONFIG_APP_BT_OTA=1 -DCONFIG_APP_BT_STATIC_PASSKEY=1 \
	-DCONFIG_APP_BT_PASSKEY_FAILURE_BUDGET=3 -DCONFIG_BT_DEVICE_NAME=\"Cranium\"

$(BUILD)/bt_passkey_policy_tests: test_bt_passkey_policy.c $(SRC)/policy/bt_passkey_policy.c $(SRC)/policy/bt_passkey_policy.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_bt_passkey_policy.c $(SRC)/policy/bt_passkey_policy.c

# bt_ota.c as every nRF7002 DK has it: offline mode selects the board's own passkey. test_bt_ota_passkey.c
# includes test_bt_ota.c and runs all of it in this build, then the tests of the passkey.
$(BUILD)/bt_ota_passkey_tests: test_bt_ota_passkey.c test_bt_ota.c $(SRC)/bt/bt_ota.c $(SRC)/bt/bt_ota.h $(SRC)/bt/bt_passkey.h \
		$(SRC)/policy/bt_ota_policy.c $(SRC)/policy/bt_ota_policy.h $(SRC)/policy/bt_passkey_policy.c $(SRC)/bt/bt_status.c \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(SRC)/ota/image_compat.h \
		stubs/host_bt.h stubs/zephyr/kernel.h $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -o $@ test_bt_ota_passkey.c $(SRC)/policy/bt_ota_policy.c \
		$(SRC)/policy/bt_passkey_policy.c $(SRC)/bt/bt_status.c $(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c \
		$(SRC)/ota/version.c $(SRC)/ota/image_compat.c $(BUILD)/cJSON.o -lm

# The console as every nRF7002 DK has it, with offline mode and the board's own passkey: BT_PASSKEY,
# BT_OFFLINE|NEW, STATUS|bluetooth, HELP and a factory reset, against a fake of bt_passkey.c. The test
# includes console_cmd.c, to get at HELP's row.
$(BUILD)/console_bt_offline_tests: test_console_bt_offline.c $(CONSOLE_SOURCES) $(SRC)/policy/bt_passkey_policy.c \
		$(BUILD)/base64.o $(CONSOLE_HEADERS)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(PASSKEY_DEFINES) -DCONFIG_APP_BT_OFFLINE=1 -o $@ \
		$(filter-out %.h $(SRC)/console_cmd.c,$^)

# bt_passkey.c, included by its test to get at its state, against a fake of TF-M's protected storage.
$(BUILD)/bt_passkey_tests: test_bt_passkey.c $(SRC)/bt/bt_passkey.c $(SRC)/bt/bt_passkey.h $(SRC)/policy/bt_passkey_policy.c \
		stubs/psa/protected_storage.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 $(PASSKEY_DEFINES) -o $@ test_bt_passkey.c \
		$(SRC)/policy/bt_passkey_policy.c

# When a board that is stuck gets restarted, and when a join may start. tests/host/mutate_stuck.py,
# mutate_join.py and mutate_net.py show that these tests notice when a policy, or what net.c tells
# it, is wrong: `make mutants` runs them.
# test_app.c has the wiring.
$(BUILD)/stuck_policy_tests: test_stuck_policy.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/stuck_policy.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_stuck_policy.c $(SRC)/policy/stuck_policy.c

$(BUILD)/join_policy_tests: test_join_policy.c $(SRC)/policy/join_policy.c $(SRC)/policy/join_policy.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_join_policy.c $(SRC)/policy/join_policy.c

.PHONY: mutants
mutants:
	CC=$(CC) python3 mutate_stuck.py
	CC=$(CC) python3 mutate_join.py
	CC=$(CC) python3 mutate_net.py

# The console of the test image that can stop the Wi-Fi chip. Every other build of it answers that
# the command does not exist, which test_console.c checks.
FAULT_DEFINES := -DCONFIG_APP_TEST_FAULT_WIFI_DEAD=1
$(BUILD)/console_fault_tests: test_console.c $(CONSOLE_SOURCES) $(BUILD)/base64.o $(CONSOLE_HEADERS)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(FAULT_DEFINES) -o $@ $(filter %.c %.o,$^)

# That image's fault itself, with a time after which it fires by itself and with none, and the main
# loop that calls it.
$(BUILD)/fault_wifi_tests: test_fault_wifi.c $(SRC)/fault_wifi.c $(SRC)/fault_wifi.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_TEST_WIFI_DEAD_AFTER_SECONDS=300 -o $@ test_fault_wifi.c

$(BUILD)/fault_wifi_command_tests: test_fault_wifi.c $(SRC)/fault_wifi.c $(SRC)/fault_wifi.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_LOG_LEVEL=0 -DCONFIG_APP_TEST_WIFI_DEAD_AFTER_SECONDS=0 -o $@ test_fault_wifi.c

$(BUILD)/app_fault_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(FAULT_DEFINES) -o $@ test_app.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c

# The console on a pseudo-terminal, for firmware/tests/hil/test_board.py. No sanitizers
# are needed for that, and the tools' tests do not have to run with their runtime.
$(BUILD)/console_sim: console_sim.c $(CONSOLE_SOURCES) $(ZEPHYR_BASE)/lib/utils/base64.c $(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) -std=c11 -O1 -g $(addprefix -I,$(SRC_DIRS)) -Istubs $(WARNINGS) $(CONSOLE_DEFINES) -o $@ $(filter %.c,$^)

$(BUILD)/console_sim_fault: console_sim.c $(CONSOLE_SOURCES) $(ZEPHYR_BASE)/lib/utils/base64.c $(CONSOLE_HEADERS)
	$(CC) -std=c11 -O1 -g $(addprefix -I,$(SRC_DIRS)) -Istubs $(WARNINGS) $(CONSOLE_DEFINES) $(FAULT_DEFINES) -o $@ $(filter %.c,$^)

# The board simulator (sim/, docs/board-simulator.md): the real update manager, golden promotion, LED
# patterns, buttons and console on a simulated board (slots, MCUboot, golden sectors, downloader,
# Wi-Fi) and a simulated cloud, driven by JSON lines on standard input and output. `make sim` runs its
# scenarios (sim/test_board_sim.py); `make test` only builds it.
SIM_DIR := sim
BOARD_SIM_SOURCES := $(SIM_DIR)/board_sim.c $(SIM_DIR)/sim_board.c $(SIM_DIR)/sim_hal.c $(SIM_DIR)/sim_cloud.c \
	$(SIM_DIR)/sim_image.c $(SIM_DIR)/sim_bt.c $(SIM_DIR)/sim_pi.c $(filter-out $(SRC)/ota/version.c,$(CONSOLE_SOURCES)) \
	$(SRC)/ota/ota_job.c $(SRC)/ota/ota_outcome.c $(SRC)/ota/image_compat.c $(SRC)/ota/image_compat_slot.c \
	$(SRC)/policy/golden_job_policy.c $(GOLDEN_SRC)/golden_record.c $(SRC)/policy/bt_ota_policy.c \
	$(SRC)/policy/bt_passkey_policy.c $(SRC)/policy/bt_offline_policy.c
# What sim_board.c and sim_bt.c include, which a change to has to rebuild them.
BOARD_SIM_INCLUDED := $(SRC)/ota/ota.c $(SRC)/ota/golden_promote.c $(SRC)/ui.c $(SRC)/health.c $(SRC)/ota/version.c \
	$(SRC)/bt/bt_passkey.c $(wildcard $(SIM_DIR)/*.h) $(SIM_DIR)/stubs/zephyr/drivers/flash.h
# The nRF7002 DK as it ships (sysbuild.conf, bt_ota.conf): updates over Bluetooth, offline mode and with
# it the board's own passkey, on the simulated Bluetooth of sim/sim_bt.c.
BOARD_SIM_BT_DEFINES := $(PASSKEY_DEFINES) -DCONFIG_APP_BT_OFFLINE=1 -DCONFIG_APP_BT_OTA_WINDOW_SECONDS=180 \
	-DCONFIG_APP_BT_OTA_TRIAL_MIN_SECONDS=60
BOARD_SIM_FLAGS := $(WARNINGS) $(CONSOLE_DEFINES) $(BOARD_SIM_BT_DEFINES) -DBOARD_SIM=1 -I. -I$(SIM_DIR) \
	-I$(SIM_DIR)/stubs -I$(GOLDEN_SRC)

# Our own diagnostics (src/own/, #365): on a firmware that has them, the boot diary, the crash record's
# fatal error hook and the hourly heartbeat run on the simulated board too, as the default build has them
# (sim/sim_own.c, sim/sim_own_crash.c), for the scenarios of TestOwnDiagnostics, which are skipped on a
# firmware without them. In the native simulators only: the WebAssembly leaves them out.
SIM_OWN := $(if $(wildcard $(SRC)/own/own_crash.c),1)
SIM_OWN_SOURCES :=
SIM_OWN_INCLUDED :=
SIM_OWN_FLAGS :=
SIM_OWN_OBJECTS :=
ifneq ($(SIM_OWN),)
OWN_STUBS := $(abspath $(SRC)/../../tests/host/stubs/own_crash)
SIM_OWN_SOURCES := $(SIM_DIR)/sim_own.c $(SRC)/boot_diary.c $(SRC)/own/heartbeat_line.c
SIM_OWN_INCLUDED := $(SRC)/own/own_heartbeat.c $(wildcard $(SRC)/own/*.h) $(SRC)/boot_diary.h
SIM_OWN_FLAGS := -DSIM_OWN=1 -DCONFIG_APP_OWN_CRASH_RECORD=1 -DCONFIG_APP_OWN_HEARTBEAT=1 \
	-DCONFIG_APP_OWN_HEARTBEAT_SECONDS=3600 -DCONFIG_APP_BOOT_DIARY=1 -I$(SRC)/own
SIM_OWN_OBJECTS := $(BUILD)/sim_own_crash.o
# The hook with the CPU faked as test_own_crash.c fakes it: that firmware's stubs/own_crash/ first.
$(BUILD)/sim_own_crash.o: $(SIM_DIR)/sim_own_crash.c $(SRC)/own/own_crash.c $(SRC)/own/crash_record.c \
		$(wildcard $(SRC)/own/*.h) $(SRC)/boot_diary.h
	@mkdir -p $(BUILD)
	$(CC) -I$(OWN_STUBS) $(CFLAGS) $(WARNINGS) -I$(SRC)/own -c -o $@ $(SIM_DIR)/sim_own_crash.c
endif

$(BUILD)/board_sim: $(BOARD_SIM_SOURCES) $(SIM_OWN_SOURCES) $(BOARD_SIM_INCLUDED) $(SIM_OWN_INCLUDED) \
		$(CONSOLE_HEADERS) $(BUILD)/cJSON.o $(BUILD)/base64.o $(SIM_OWN_OBJECTS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(BOARD_SIM_FLAGS) $(SIM_OWN_FLAGS) -o $@ $(BOARD_SIM_SOURCES) $(SIM_OWN_SOURCES) \
		$(SIM_OWN_OBJECTS) $(BUILD)/cJSON.o $(BUILD)/base64.o -lm

# The board with the Raspberry Pi's link (sim/sim_pi.c, which includes the real src/pi/pi_link.c), for a
# firmware that has it, #58 and the pull requests on it: `make sim SIM_SRC=<root>` builds this one in place
# of build/board_sim when <root> has src/pi, and runs the scenarios on it, the Pi link's and the stand-in
# Pi's among them (`make sim-pi` too, and fails without the link). With src/pi/pi_dlink.c it is a Pi delta
# build (CONFIG_APP_PI_DELTA, as build.sh --pi makes), whose link also answers the Pi's update requests
# from a card in memory.
SIM_PI_LINK_SOURCES := $(wildcard $(SRC)/pi/pi_frame.c $(SRC)/pi/pi_rx.c)
SIM_PI_DELTA_SOURCES := $(if $(wildcard $(SRC)/pi/pi_dlink.c),$(wildcard $(SRC)/pi/pi_dlink.c $(SRC)/pi/pi_card.c \
	$(SRC)/pi/pi_delta_fmt.c $(SRC)/pi/pi_sha256.c $(SRC)/pi/pi_os.c))
SIM_PI_DEFINES := -DSIM_PI=1 -DCONFIG_APP_PI_LINK=1 $(if $(SIM_PI_DELTA_SOURCES),-DCONFIG_APP_PI_DELTA=1 \
	-DCONFIG_APP_PI_DELTA_MAX_BLOCKS=262144 -DCONFIG_APP_PI_DELTA_RUN_BLOCKS=16 \
	-DCONFIG_APP_PI_DELTA_DOWNLOAD_ATTEMPTS=10 -DCONFIG_APP_PI_DELTA_HTTP_BUF=1024 \
	-DCONFIG_APP_PI_DELTA_HTTP_TIMEOUT_S=30 -DCONFIG_APP_PI_DELTA_STACK_SIZE=5120 -DCONFIG_APP_PI_DELTA_PRIORITY=10 \
	-DCONFIG_APP_PI_DELTA_LINK_STACK_SIZE=2048 -DCONFIG_APP_PI_DELTA_LINK_PRIORITY=5)
$(BUILD)/board_sim_pi: $(BOARD_SIM_SOURCES) $(SIM_OWN_SOURCES) $(SIM_PI_LINK_SOURCES) $(SIM_PI_DELTA_SOURCES) \
		$(BOARD_SIM_INCLUDED) $(SIM_OWN_INCLUDED) $(wildcard $(SRC)/pi/*.h) $(SIM_DIR)/stubs/zephyr/drivers/spi.h \
		$(CONSOLE_HEADERS) $(BUILD)/cJSON.o $(BUILD)/base64.o $(SIM_OWN_OBJECTS)
	@test -n "$(SIM_PI_LINK_SOURCES)" || { echo "board_sim_pi: $(SRC)/pi has no Pi link (pi_frame.c, pi_rx.c)" >&2; exit 1; }
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(BOARD_SIM_FLAGS) $(SIM_OWN_FLAGS) $(SIM_PI_DEFINES) -I$(SRC)/pi -o $@ $(BOARD_SIM_SOURCES) \
		$(SIM_OWN_SOURCES) $(SIM_PI_LINK_SOURCES) $(SIM_PI_DELTA_SOURCES) $(SIM_OWN_OBJECTS) $(BUILD)/cJSON.o \
		$(BUILD)/base64.o -lm

# The scenarios' simulator: with the Pi's link when the firmware has it.
SIM_BIN := $(if $(SIM_PI_LINK_SOURCES),$(BUILD)/board_sim_pi,$(BUILD)/board_sim)

.PHONY: sim-pi
sim-pi: $(BUILD)/board_sim_pi
	BOARD_SIM=$(BUILD)/board_sim_pi BOARD_SIM_VERSION=$(SRC)/../VERSION python3 $(SIM_DIR)/test_board_sim.py

.PHONY: sim
sim: $(SIM_BIN)
	BOARD_SIM=$(SIM_BIN) BOARD_SIM_VERSION=$(SRC)/../VERSION python3 $(SIM_DIR)/test_board_sim.py
ifndef SIM_SRC
	-@python3 $(SIM_DIR)/wasm_stamp.py check $(WASM_STAMP)
endif

# The same simulator as WebAssembly, for the console's Simulate page: one ES module with the WebAssembly
# inside (SINGLE_FILE), which the console serves as a script, and beside it what it was built from. It
# needs emscripten's emcc; without it, this says so and builds nothing.
EMCC ?= emcc
WASM_OUT := ../../../cloud/web/src/site/assets/board-sim.js
WASM_STAMP := ../../../cloud/web/src/site/assets/board-sim.json
WASM_FLAGS := -sMODULARIZE=1 -sEXPORT_ES6=1 -sSINGLE_FILE=1 -sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH=1 \
	-sSTACK_SIZE=262144 -sFILESYSTEM=0 -sEXPORTED_RUNTIME_METHODS=ccall \
	-sEXPORTED_FUNCTIONS=_board_sim_start,_board_sim_command,_board_sim_quit
.PHONY: wasm
wasm:
	@command -v $(EMCC) > /dev/null 2>&1 || { echo "wasm: emcc (emscripten) is not installed, so nothing was built" >&2; exit 1; }
	$(EMCC) -std=c11 -O2 $(addprefix -I,$(SRC_DIRS)) -Istubs -I$(CJSON_DIR) $(BOARD_SIM_FLAGS) $(WASM_FLAGS) \
		-o $(WASM_OUT) $(BOARD_SIM_SOURCES) $(CJSON_DIR)/cJSON.c $(ZEPHYR_BASE)/lib/utils/base64.c -lm
	python3 $(SIM_DIR)/wasm_stamp.py write $(WASM_STAMP) "$$($(EMCC) --version | head -n 1)" $(BOARD_SIM_SOURCES) \
		$(BOARD_SIM_INCLUDED) $(CONSOLE_HEADERS) Makefile

clean:
	rm -rf $(BUILD)
