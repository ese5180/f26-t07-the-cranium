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

CC ?= cc
SANITIZE := -fsanitize=address,undefined -fno-sanitize-recover=undefined
# The firmware's sources are in folders under src/, each on the include path, as in its CMakeLists.txt.
SRC_DIRS := $(SRC) $(addprefix $(SRC)/,bt cloud mflt own ota pi policy)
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

.PHONY: test clean beat_pace_as_typed
# main.c with the light heartbeat off and at its other paces, as a prerequisite-only rule of its own as well,
# and what it does with a pace that is not written as a number of JSON.
BEAT_PACES := 1 10 30 60
test: $(BUILD)/app_no_beat_tests $(foreach pace,$(BEAT_PACES),$(BUILD)/app_beat_$(pace)_tests) beat_pace_as_typed
# The Pi update suites, as a prerequisite-only rule of their own so that the list above stays as it is.
test: $(BUILD)/pi_delta_tests $(BUILD)/pi_delta_harness $(BUILD)/ota_pi_tests $(BUILD)/pi_rx_frames_tests $(BUILD)/pi_rx_frames_delta_tests $(BUILD)/app_pi_tests $(BUILD)/pi_os_tests $(BUILD)/pi_delta_ota_tests $(BUILD)/pi_delta_ota_stream.o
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
		$(BUILD)/console_bt_offline_tests $(BUILD)/console_more_sections_tests $(BUILD)/sessions_tests \
		$(BUILD)/bt_offline_tests $(BUILD)/golden_record_tests \
		$(BUILD)/golden_promote_tests $(BUILD)/golden_promote_bt_tests $(BUILD)/pi_rx_tests \
		$(BUILD)/crash_record_tests $(BUILD)/own_crash_tests $(BUILD)/heartbeat_line_tests $(BUILD)/own_heartbeat_tests \
		$(BUILD)/boot_diary_tests
	./$(BUILD)/host_tests
	./$(BUILD)/console_tests
	./$(BUILD)/console_output_tests
	./$(BUILD)/app_tests
	./$(BUILD)/app_no_beat_tests
	./$(BUILD)/app_beat_1_tests
	./$(BUILD)/app_beat_10_tests
	./$(BUILD)/app_beat_30_tests
	./$(BUILD)/app_beat_60_tests
	./$(BUILD)/ui_tests
	./$(BUILD)/golden_policy_tests
	./$(BUILD)/golden_record_tests
	./$(BUILD)/golden_promote_tests
	./$(BUILD)/golden_promote_bt_tests
	./$(BUILD)/crash_record_tests
	./$(BUILD)/own_crash_tests
	./$(BUILD)/boot_diary_tests
	./$(BUILD)/heartbeat_line_tests
	./$(BUILD)/own_heartbeat_tests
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
	./$(BUILD)/console_more_sections_tests
	./$(BUILD)/sessions_tests
	./$(BUILD)/pi_rx_tests
	./$(BUILD)/pi_delta_tests
	./$(BUILD)/pi_os_tests
	./$(BUILD)/pi_delta_ota_tests
	./$(BUILD)/ota_pi_tests
	./$(BUILD)/pi_rx_frames_tests
	./$(BUILD)/pi_rx_frames_delta_tests
	./$(BUILD)/app_pi_tests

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

# What the board does with a message's text from the Raspberry Pi (src/pi/pi_rx.c): control characters and
# bytes that are not valid UTF-8 become '?', and a message is not cut inside a character. It needs nothing
# but the C library.
$(BUILD)/pi_rx_tests: test_pi_rx.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_rx.h $(SRC)/pi/pi_frame.c $(SRC)/pi/pi_frame.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -I$(SRC)/pi -o $@ test_pi_rx.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_frame.c

# From 1.20.0, Raspberry Pi delta updates (src/pi/, docs/pi-delta-update.md): the manifest and the card's
# formats, the update against a card in memory that loses power at every write in turn, is pulled out or
# fails, and a server that drops the connection or sends wrong bytes; every request of the Pi's link, the
# malformed ones too; and the "pi_delta" job document, with CONFIG_APP_PI_DELTA as a Pi build has it.
PI_DELTA_SOURCES := $(SRC)/pi/pi_frame.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_sha256.c $(SRC)/pi/pi_delta_fmt.c \
	$(SRC)/pi/pi_card.c $(SRC)/pi/pi_delta.c $(SRC)/pi/pi_dlink.c $(SRC)/pi/pi_http.c $(SRC)/pi/pi_os.c \
	$(SRC)/pi/pi_stream.c
PI_DELTA_HEADERS := $(wildcard $(SRC)/pi/*.h) pi_delta_fakes.h
$(BUILD)/pi_delta_tests: test_pi_delta.c pi_delta_fakes.c $(PI_DELTA_SOURCES) $(PI_DELTA_HEADERS) \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_job.h $(SRC)/ota/version.c $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_PI_DELTA=1 -o $@ test_pi_delta.c pi_delta_fakes.c \
		$(PI_DELTA_SOURCES) $(SRC)/ota/ota_job.c $(SRC)/ota/version.c $(BUILD)/cJSON.o -lm

# From 1.20.0, Raspberry Pi OS updates with A/B slots and tryboot (src/pi/pi_os.c, docs/pi-os-update.md): the
# file area's header and its place on the card, the download with a power cut at each write in turn, a lost
# connection, a withdrawn job, a bad SHA-256, a card that fails; every file request of the Pi's link, the
# malformed ones too; what a job decides and reports from the Pi's result and status; the heartbeat's "os"
# part; and the "pi_os" job document.
$(BUILD)/pi_os_tests: test_pi_os.c pi_delta_fakes.c $(PI_DELTA_SOURCES) $(PI_DELTA_HEADERS) \
		$(SRC)/ota/ota_job.c $(SRC)/ota/ota_job.h $(SRC)/ota/version.c $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_PI_DELTA=1 -o $@ test_pi_os.c pi_delta_fakes.c \
		$(PI_DELTA_SOURCES) $(SRC)/ota/ota_job.c $(SRC)/ota/version.c $(BUILD)/cJSON.o -lm
# The board's glue for both kinds of Pi update (src/pi/pi_delta_ota.c), the real source with the card in memory,
# a cloud that records the job's reports, no network, and the update's thread run until it waits: a pi_os job
# whose download keeps failing ends after CONFIG_APP_PI_DELTA_DOWNLOAD_ATTEMPTS calls, after a delta job too; a
# card swapped while a file is offered gives neither its file nor its result to the job.
PI_DELTA_OTA_DEFINES := -DCONFIG_APP_PI_DELTA=1 -DCONFIG_APP_PI_DELTA_MAX_BLOCKS=256 \
	-DCONFIG_APP_PI_DELTA_RUN_BLOCKS=16 -DCONFIG_APP_PI_DELTA_DOWNLOAD_ATTEMPTS=10 \
	-DCONFIG_APP_PI_DELTA_HTTP_BUF=1024 -DCONFIG_APP_PI_DELTA_HTTP_TIMEOUT_S=30 \
	-DCONFIG_APP_PI_DELTA_STACK_SIZE=5120 -DCONFIG_APP_PI_DELTA_PRIORITY=10 \
	-DCONFIG_APP_DOWNLOAD_SEC_TAG=202 -DCONFIG_APP_LOG_LEVEL=0
$(BUILD)/pi_delta_ota_tests: test_pi_delta_ota.c $(SRC)/pi/pi_delta_ota.c pi_delta_fakes.c $(PI_DELTA_SOURCES) \
		$(PI_DELTA_HEADERS) stubs/zephyr/net/socket.h stubs/host_ota.h $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(PI_DELTA_OTA_DEFINES) -o $@ test_pi_delta_ota.c pi_delta_fakes.c \
		$(PI_DELTA_SOURCES) $(BUILD)/cJSON.o -lm
# The streaming build of pi_delta_ota.c (APP_PI_OS_STREAM), compiled only: its threads and mutex are the
# board's. What it streams is tested through pi_delta_harness stream (pi/tests/test_cranium_fetch.py).
$(BUILD)/pi_delta_ota_stream.o: test_pi_delta_ota.c $(SRC)/pi/pi_delta_ota.c $(PI_DELTA_HEADERS) \
		stubs/zephyr/kernel.h stubs/zephyr/net/socket.h stubs/host_ota.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(PI_DELTA_OTA_DEFINES) -DCONFIG_APP_PI_OS_STREAM=1 \
		-DCONFIG_APP_PI_OS_STREAM_WINDOW=1024 -c -o $@ test_pi_delta_ota.c
# The Pi message link's receiver (src/pi/pi_rx.c, docs/pi-link.md) sorting frames by type, as every build
# without Pi delta updates has it, and with them, where their requests go to pi_dlink.c and everything else
# stays as it was. (pi_rx_tests, above, is #58's test of the text in a message.)
$(BUILD)/pi_rx_frames_tests: test_pi_rx_frames.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_frame.c $(SRC)/pi/pi_rx.h $(SRC)/pi/pi_frame.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_pi_rx_frames.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_frame.c
$(BUILD)/pi_rx_frames_delta_tests: test_pi_rx_frames.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_frame.c $(SRC)/pi/pi_rx.h $(SRC)/pi/pi_frame.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_PI_DELTA=1 -o $@ test_pi_rx_frames.c $(SRC)/pi/pi_rx.c $(SRC)/pi/pi_frame.c

# The same code as a program for firmware/tests/hil/test_pi_delta.py: it runs an update from a package that
# tools/pi_image.py built and signed (checked with MCUboot's own ECDSA, tinycrypt, against the key it is
# given), onto a card image in a file, and then answers the Pi's frames on stdin and stdout, which
# tools/pi_delta_sim.py sends as the Pi would.
TINYCRYPT := $(ZEPHYR_BASE)/../bootloader/mcuboot/ext/tinycrypt/lib
TINYCRYPT_SOURCES := $(TINYCRYPT)/source/ecc.c $(TINYCRYPT)/source/ecc_dsa.c $(TINYCRYPT)/source/sha256.c \
	$(TINYCRYPT)/source/utils.c
TINYCRYPT_OBJECTS := $(patsubst $(TINYCRYPT)/source/%.c,$(BUILD)/tinycrypt/%.o,$(TINYCRYPT_SOURCES))
$(BUILD)/tinycrypt/%.o: $(TINYCRYPT)/source/%.c
	@mkdir -p $(BUILD)/tinycrypt
	$(CC) $(CFLAGS) -I$(TINYCRYPT)/include -c -o $@ $<
$(BUILD)/pi_delta_harness: pi_delta_harness.c pi_delta_fakes.c $(PI_DELTA_SOURCES) $(PI_DELTA_HEADERS) $(TINYCRYPT_OBJECTS) \
		$(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_PI_DELTA=1 -I$(TINYCRYPT)/include -o $@ pi_delta_harness.c \
		pi_delta_fakes.c $(PI_DELTA_SOURCES) $(TINYCRYPT_OBJECTS) $(BUILD)/cJSON.o -lm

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

# main.c with CONFIG_APP_BEAT_INTERVAL_SECONDS at 0 (the light heartbeat, from 1.20.4, which every other
# build of test_app.c has at 5 s as a board does): nothing goes between the full reports, and they say no
# "beat". Every other test of the file runs in it too, as on a board built that way.
$(BUILD)/app_no_beat_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -DCONFIG_APP_BEAT_INTERVAL_SECONDS=0 -o $@ test_app.c \
		$(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c

# main.c at the other paces Kconfig takes for the light heartbeat (1 to 60 s; BEAT_PACES above): 1 s, a
# heartbeat at every tick but a full report's own; 10 s, the pace that halves its cost; and 30 and 60 s, at and
# above the full report's interval, where a light heartbeat goes only when a full report is late, and the report
# says the pace all the same. Every other test of the file runs in each, as on a board built that way.
$(BUILD)/app_beat_%_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -DCONFIG_APP_BEAT_INTERVAL_SECONDS=$* -o $@ test_app.c \
		$(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c

# Kconfig hands an int on as it was typed, and main.c writes the pace into its report as text: 05 or +5 would
# be no JSON, and 010 is 8 to the compiler. main.c's BUILD_ASSERT must stop each of those builds, and with its
# own words, not for something else that is wrong with them.
beat_pace_as_typed: test_app.c $(SRC)/main.c $(CONSOLE_HEADERS)
	@mkdir -p $(BUILD)
	@for typed in 05 010 +5; do \
		if $(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -DCONFIG_APP_BEAT_INTERVAL_SECONDS=$$typed \
				-fsyntax-only test_app.c 2> $(BUILD)/beat_pace_as_typed.log; then \
			echo "FAIL: main.c builds with the light heartbeat's pace written as $$typed"; exit 1; \
		fi; \
		if ! grep -q "must be written without a sign or a leading zero" $(BUILD)/beat_pace_as_typed.log; then \
			echo "FAIL: a pace written as $$typed stops the build, but not with main.c's own check:"; \
			cat $(BUILD)/beat_pace_as_typed.log; exit 1; \
		fi; \
	done
	@echo "main.c does not build with the light heartbeat's pace written as 05, 010 or +5"

# main.c in a Pi build (CONFIG_APP_PI_DELTA, from 1.20.0): the heartbeat carries the SD card after its
# uptime, against a fake of pi_delta_ota_report(), and goes without it when the card cannot be read.
$(BUILD)/app_pi_tests: test_app.c $(SRC)/main.c $(SRC)/net.c $(SRC)/diag.c $(SRC)/stuck.c $(SRC)/policy/stuck_policy.c $(SRC)/policy/join_policy.c \
		$(CONSOLE_HEADERS) $(PI_DELTA_HEADERS) $(BUILD)/cJSON.o
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) -DCONFIG_APP_PI_DELTA=1 -o $@ test_app.c $(SRC)/policy/stuck_policy.c \
		$(SRC)/policy/join_policy.c $(BUILD)/cJSON.o -lm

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
		-DCONFIG_APP_OWN_HEARTBEAT=1 -o $@ test_cloud_events.c $(BUILD)/cJSON.o -lm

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

# From 1.22.4, our own record of a crash (src/own/crash_record.c) and the hourly heartbeat line
# (src/own/heartbeat_line.c): plain C, each included by its test. What the heartbeat counts
# (src/own/own_heartbeat.c), included by its test against a fake clock, links, supply and board log.
$(BUILD)/crash_record_tests: test_crash_record.c $(SRC)/own/crash_record.c $(SRC)/own/crash_record.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_crash_record.c

# The fatal error hook itself (src/own/own_crash.c), included by its test with crash_record.c, against fakes
# of Zephyr and the CPU: stubs/own_crash/ comes first on the include path, with empty headers.
$(BUILD)/own_crash_tests: test_own_crash.c $(SRC)/own/own_crash.c $(SRC)/own/crash_record.c $(SRC)/own/crash_record.h \
		$(SRC)/own/own.h $(SRC)/boot_diary.h
	@mkdir -p $(BUILD)
	$(CC) -Istubs/own_crash $(CFLAGS) $(WARNINGS) -o $@ test_own_crash.c

# The boot diary (src/boot_diary.c), from 1.22.4 the one that numbers a crash from before main() and sends the
# crash record, marking it sent once AWS IoT acknowledges it: included by its test, against fakes of storage,
# the shadow and own.h's record.
$(BUILD)/boot_diary_tests: test_boot_diary.c $(SRC)/boot_diary.c $(SRC)/boot_diary.h $(SRC)/own/own.h \
		$(SRC)/own/crash_record.h $(SRC)/cloud/cloud.h $(SRC)/store.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_OWN_CRASH_RECORD=1 -DCONFIG_APP_LOG_LEVEL=0 -o $@ test_boot_diary.c

$(BUILD)/heartbeat_line_tests: test_heartbeat_line.c $(SRC)/own/heartbeat_line.c $(SRC)/own/heartbeat_line.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -o $@ test_heartbeat_line.c

$(BUILD)/own_heartbeat_tests: test_own_heartbeat.c $(SRC)/own/own_heartbeat.c $(SRC)/own/heartbeat_line.c \
		$(SRC)/own/heartbeat_line.h $(SRC)/own/supply.h $(SRC)/mflt/mflt.h $(SRC)/cloud/cloud_events.h
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) -DCONFIG_APP_OWN_HEARTBEAT=1 -DCONFIG_APP_OWN_HEARTBEAT_SECONDS=3600 \
		-DCONFIG_APP_CLOUD_EVENTS=1 -o $@ test_own_heartbeat.c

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
GOLDEN_SRC := ../../app/sysbuild/mcuboot/golden/src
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

# From 1.20.0, a Pi build (CONFIG_APP_PI_DELTA): which jobs ota.c hands to the Pi side, against a fake of it.
$(BUILD)/ota_pi_tests: $(OTA_DEPS)
	@mkdir -p $(BUILD)
	$(CC) $(CFLAGS) $(WARNINGS) $(COMPAT_DEFINES) -DTEST_NO_CONSENT=1 -DCONFIG_APP_PI_DELTA=1 -o $@ $(OTA_SOURCES)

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

# The same with two STATUS sections more than the nRF7002 DK has (MORE_STATUS_SECTIONS), whose list
# no longer fits in the 48 bytes cmd_status() had up to 1.19.6: under the address sanitizer, that
# wrote past the end of them.
$(BUILD)/console_more_sections_tests: test_console_bt_offline.c $(CONSOLE_SOURCES) \
		$(SRC)/policy/bt_passkey_policy.c $(BUILD)/base64.o $(CONSOLE_HEADERS)
	$(CC) $(CFLAGS) $(WARNINGS) $(CONSOLE_DEFINES) $(PASSKEY_DEFINES) -DCONFIG_APP_BT_OFFLINE=1 \
		-DMORE_STATUS_SECTIONS=1 -o $@ $(filter-out %.h $(SRC)/console_cmd.c,$^)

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

clean:
	rm -rf $(BUILD)
