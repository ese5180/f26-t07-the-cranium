/*
 * The firmware of the simulated board: the real src/ota/ota.c, src/ota/golden_promote.c, src/ui.c,
 * src/health.c and src/ota/version.c, included here as the host tests include them, to clear their
 * RAM at a restart. The console's code is linked as it is (console_cmd.c and the rest), on the fake
 * board of console_fakes.c. The board is built as the nRF7002 DK ships, with Bluetooth and offline
 * mode (the Makefile's BOARD_SIM_BT_DEFINES), on the simulated Bluetooth of sim_bt.c.
 *
 * What main.c does around them is done here, in the same order and with the same decisions, and
 * says where in main.c it comes from: the boot sequence, the 1 s tick, the event queue, the UI's
 * state, the buttons, a cloud connection coming up. main.c itself is not compiled in: it starts
 * threads and the network stack, and test_app.c tests it.
 *
 * Only one thing differs from a build of the board: what runs is what the primary slot's header
 * says, not what this code was built as (fw_version_running(), below).
 */

#include <errno.h>
#include <setjmp.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>

#include "sim.h"

/* ---- the firmware's log, to the protocol ------------------------------------------------------ */

#undef LOG_ERR
#undef LOG_WRN
#undef LOG_INF
#undef LOG_DBG
#define LOG_ERR(...) sim_log(SIM_MODULE, "err", __VA_ARGS__)
#define LOG_WRN(...) sim_log(SIM_MODULE, "wrn", __VA_ARGS__)
#define LOG_INF(...) sim_log(SIM_MODULE, "inf", __VA_ARGS__)
#define LOG_DBG(...) do { } while (0)

/* ---- the nRF7002 DK's Kconfig, as far as these modules read it -------------------------------- */

#undef CONFIG_APP_LOG_LEVEL
#define CONFIG_APP_LOG_LEVEL                     3
#define CONFIG_APP_OTA_DOWNLOAD_ATTEMPTS         5
#define CONFIG_APP_OTA_SELF_TEST_TIMEOUT_SECONDS 300
#define CONFIG_APP_WATCHDOG_TIMEOUT_SECONDS      120
#define CONFIG_APP_GOLDEN_PROMOTE                1

/* ---- the real modules ------------------------------------------------------------------------- */

/* version.c with its idea of the running version renamed, so that the slot's can take its place. */
#define fw_version_running        fw_version_built_in
#define fw_version_running_string fw_version_built_in_string
#include "version.c"
#undef fw_version_running
#undef fw_version_running_string
const struct fw_version *fw_version_running(void);
const char *fw_version_running_string(void);

/* The host stubs give every partition the ID 1. */
#include <zephyr/storage/flash_map.h>
#undef PARTITION_ID
#define PARTITION_ID(label) SIM_AREA_##label

#define SIM_MODULE "ota"
#include "ota.c"
#undef SIM_MODULE

#define SIM_MODULE "golden"
#include "golden_promote.c"
#undef SIM_MODULE

/* ui.c before health.c: the GPIO stub's DT_ALIAS is the one that has to hold. */
#define SIM_MODULE "ui"
#include "ui.c"
#undef SIM_MODULE

#define SIM_MODULE "health"
#include "health.c"
#undef SIM_MODULE

#define SIM_MODULE "main"

#include "bt_offline.h"
#include "bt_ota.h"
#include "console.h"
#include "console_cmd.h"
#include "console_fakes.h"
#include "console_port.h"
#include "device.h"
#include "factory.h"
#include "identity.h"
#include "net.h"
#include "ota_job.h"
#include "sim_board.h"
#include "sim_bt.h"
#include "sim_pi.h"

#if defined(SIM_OWN)
/* Our own diagnostics (#365), on a firmware with src/own: the boot diary, the crash record, the heartbeat. */
#include "boot_diary.h"
#include "mflt.h"
#include "sim_own.h"
#endif

/* ---- the board ---------------------------------------------------------------------------------- */

#define SIM_STEP_MS        25
#define SIM_QUEUE_MAX      64
#define SIM_TIMERS_MAX     4
#define SIM_JOIN_MS        1000
#define SIM_CONNECT_MS     1000
#define SIM_SSID       "sim-network"
#define SIM_PASSPHRASE "sim-passphrase"

static struct {
	bool powered;
	/* The application runs: powered, and the bootloader found something to start. */
	bool running;
	int64_t booted_at;
	int64_t next_tick;
	/* sys_reboot() was called, and why the next boot says it started. */
	bool restart;
	const char *reset_reason;

	/* The world: the access point is in range. */
	bool network_in_range;
	int64_t join_at;
	int64_t connect_at;

	bool held[4];
	bool watch_leds;
	int leds[4];

	struct app_event queue[SIM_QUEUE_MAX];
	int queue_head;
	int queue_count;

	struct {
		struct k_timer *timer;
		int64_t due;
		int period;
	} timers[SIM_TIMERS_MAX];

	/* How much of the fake board's output has gone out. */
	size_t echo_sent;
	size_t output_sent;
	size_t events_sent;
#if defined(SIM_OWN)
	size_t cloud_events_sent;
#endif
} board;

static jmp_buf *reboot_target;

/* Calls into the firmware go through this: a sys_reboot() inside ends up back here. */
#define FIRMWARE(...)                                                                          \
	do {                                                                                   \
		jmp_buf here;                                                                  \
		jmp_buf *volatile outer = reboot_target;                                       \
		reboot_target = &here;                                                         \
		if (setjmp(here) == 0) {                                                       \
			__VA_ARGS__;                                                           \
		}                                                                              \
		reboot_target = outer;                                                         \
	} while (0)

void sim_log(const char *module, const char *level, const char *format, ...)
{
	char text[512];
	va_list args;
	cJSON *fields = cJSON_CreateObject();

	va_start(args, format);
	(void)vsnprintf(text, sizeof(text), format, args);
	va_end(args);
	cJSON_AddStringToObject(fields, "module", module);
	cJSON_AddStringToObject(fields, "level", level);
	cJSON_AddStringToObject(fields, "text", text);
	sim_emit("log", fields);
}

/* ---- what the firmware asks of the kernel and the platform -------------------------------------- */

const struct device host_uart;

bool device_is_ready(const struct device *dev)
{
	(void)dev;
	return true;
}

long long k_uptime_get(void)
{
	return board.running ? sim_now_ms() - board.booted_at : 0;
}

void k_timer_start(struct k_timer *timer, k_timeout_t duration, k_timeout_t period)
{
	int free_slot = -1;

	for (int i = 0; i < SIM_TIMERS_MAX; i++) {
		if (board.timers[i].timer == timer || (board.timers[i].timer == NULL && free_slot < 0)) {
			free_slot = i;
			if (board.timers[i].timer == timer) {
				break;
			}
		}
	}
	if (free_slot < 0) {
		abort();
	}
	board.timers[free_slot].timer = timer;
	board.timers[free_slot].due = sim_now_ms() + duration;
	board.timers[free_slot].period = period;
}

void k_timer_stop(struct k_timer *timer)
{
	for (int i = 0; i < SIM_TIMERS_MAX; i++) {
		if (board.timers[i].timer == timer) {
			board.timers[i].timer = NULL;
		}
	}
}

void host_log_panic(void)
{
}

void sys_reboot(int type)
{
	(void)type;
	board.restart = true;
	if (board.reset_reason == NULL) {
		board.reset_reason = "software";
	}
	if (reboot_target == NULL) {
		abort();
	}
	longjmp(*reboot_target, 1);
}

void app_restart(int why)
{
	(void)why;
	sys_reboot(SYS_REBOOT_COLD);
}

int wdt_install_timeout(const struct device *dev, const struct wdt_timeout_cfg *cfg)
{
	(void)dev;
	(void)cfg;
	return 0;
}

int wdt_setup(const struct device *dev, uint8_t options)
{
	(void)dev;
	(void)options;
	return 0;
}

int wdt_feed(const struct device *dev, int channel_id)
{
	(void)dev;
	(void)channel_id;
	return 0;
}

const struct fw_version *fw_version_running(void)
{
	return sim_hal_running();
}

const char *fw_version_running_string(void)
{
	static char text[FW_VERSION_STRING_MAX];

	(void)fw_version_to_string(sim_hal_running(), text, sizeof(text));
	return text;
}

int app_event_post(const struct app_event *event)
{
	if (board.queue_count == SIM_QUEUE_MAX) {
		return -ENOMSG;
	}
	board.queue[(board.queue_head + board.queue_count) % SIM_QUEUE_MAX] = *event;
	board.queue_count++;
	return 0;
}

bool sim_board_link_up(void)
{
	return board.running && fake.link_up;
}

/* ---- main.c's decisions ---------------------------------------------------------------------------- */

static bool provisioned(void)
{
	return identity_settings_get() != NULL && net_has_credentials();
}

/* main.c's update_ui(). */
static void update_ui(void)
{
	if (bt_ota_is_open()) {
		ui_set_state(bt_ota_ui_state());
		return;
	}

	switch (ota_state()) {
	case OTA_AWAITING_USER:
		ui_set_state(UI_UPDATE_OFFERED);
		return;
	case OTA_RETRY_WAIT:
	case OTA_REFRESHING:
	case OTA_STARTING:
	case OTA_DOWNLOADING:
	case OTA_VERIFYING:
	case OTA_COMMITTING:
	case OTA_REBOOTING:
		ui_set_state(UI_UPDATE_IN_PROGRESS);
		return;
	case OTA_TESTING:
		ui_set_state(UI_UPDATE_TESTING);
		return;
	default:
		break;
	}

	if (device_is_factory()) {
		ui_set_state(UI_FACTORY);
	} else if (!provisioned()) {
		ui_set_state(UI_UNPROVISIONED);
	} else if (!net_is_up()) {
		ui_set_state(UI_NETWORK_CONNECTING);
	} else if (!cloud_is_connected()) {
		ui_set_state(UI_CLOUD_CONNECTING);
	} else {
		ui_set_state(UI_ONLINE);
	}
}

/* main.c's on_button(): Bluetooth first, then holding Button 2 is a factory reset. */
static void on_button(const struct app_event *event)
{
	if (bt_ota_on_button(event->button.id, event->button.long_press, event->button.physical)) {
		return;
	}

	if (event->button.id == APP_BUTTON_2 && event->button.long_press) {
		if (ota_state() != OTA_IDLE) {
			LOG_WRN("Factory reset ignored while an update is in progress");
			return;
		}

		cloud_disconnect();
		(void)factory_reset();
		board.reset_reason = "factory reset";
		sys_reboot(SYS_REBOOT_COLD);
	}

	ota_on_button(event->button.id);
}

/* What the board reports in its shadow, from the modules' own getters. main.c's report has more. */
static void publish_report(void)
{
	cJSON *reported;
	cJSON *ota_object;
	char golden[160] = "{";
	const char *job = ota_job_id();

	if (!cloud_is_connected()) {
		return;
	}
	reported = cJSON_CreateObject();
	cJSON_AddStringToObject(reported, "firmware", fw_version_running_string());
	cJSON_AddStringToObject(reported, "board", CONFIG_APP_BOARD_TYPE);
	ota_object = cJSON_AddObjectToObject(reported, "ota");
	cJSON_AddStringToObject(ota_object, "state", ota_state_name());
	if (job != NULL) {
		cJSON_AddStringToObject(ota_object, "job", job);
	} else {
		cJSON_AddNullToObject(ota_object, "job");
	}
	cJSON_AddNumberToObject(ota_object, "progress", ota_progress());
	cJSON_AddStringToObject(ota_object, "last_result", ota_last_result());
	cJSON_AddStringToObject(ota_object, "last_error", ota_last_error());
	if (golden_promote_report(golden + 1, sizeof(golden) - 2) > 0) {
		cJSON *parsed;

		strcat(golden, "}");
		parsed = cJSON_Parse(golden);
		if (parsed != NULL && parsed->child != NULL) {
			cJSON *item = parsed->child;

			cJSON_DetachItemViaPointer(parsed, item);
			cJSON_AddItemToObject(reported, "golden", item);
		}
		cJSON_Delete(parsed);
	}
	sim_cloud_shadow_report(reported);
}

/* main.c's APP_EVENT_CLOUD_UP. */
static void on_cloud_up(void)
{
	LOG_INF("Connected to AWS IoT");
	console_event("app", "Connected to AWS IoT");
	ota_on_cloud_up();
	publish_report();
#if defined(SIM_OWN)
	boot_diary_stage(BOOT_DIARY_CLOUD_UP);
	boot_diary_report();
#endif
}

static void dispatch(const struct app_event *event)
{
	switch (event->type) {
	case APP_EVENT_JOB_ACK:
		ota_on_job_ack(event->job_ack.kind, event->job_ack.sequence, event->job_ack.accepted,
			       event->job_ack.permanent);
		break;
	case APP_EVENT_BUTTON:
		on_button(event);
		break;
	case APP_EVENT_DOWNLOAD:
		ota_on_download(event->download.what, event->download.value);
		break;
	default:
		break;
	}
	update_ui();
}

/* cloud.c's job topics, through main.c's on_job_message(): parsed as cloud.c parses them. */
static void deliver(const struct sim_cloud_message *message)
{
	static struct ota_job job;
	const struct identity_settings *settings = identity_settings_get();
	enum ota_job_result result;

	switch (message->kind) {
	case SIM_CLOUD_NOTIFY_NEXT:
		memset(&job, 0, sizeof(job));
		ota_on_job_message(CLOUD_JOB_NOTIFY_NEXT, OTA_JOB_NONE, &job);
		break;
	case SIM_CLOUD_NEXT:
		memset(&job, 0, sizeof(job));
		result = ota_job_parse(message->payload, strlen(message->payload),
				       settings != NULL ? settings->download_url_prefix : "", &job);
		ota_on_job_message(CLOUD_JOB_GET_ACCEPTED, result, &job);
		break;
	case SIM_CLOUD_ACK: {
		struct app_event event = { .type = APP_EVENT_JOB_ACK };

		event.job_ack.kind = message->token_kind;
		event.job_ack.sequence = message->token_sequence;
		event.job_ack.accepted = message->accepted;
		event.job_ack.permanent = message->permanent;
		(void)app_event_post(&event);
		break;
	}
	}
	update_ui();
}

static void cloud_down(void)
{
	if (fake.cloud_connected) {
		console_event("app", "Disconnected from AWS IoT");
#if defined(SIM_OWN)
		mflt_note_cloud_lost();
#endif
	}
	fake.cloud_connected = false;
	sim_cloud_set_connected(false);
}

static void link_down(void)
{
	if (fake.link_up) {
		console_event("WIFI", "disconnected");
#if defined(SIM_OWN)
		mflt_on_net_down();
#endif
	}
	fake.link_up = false;
	cloud_down();
	sim_hal_download_link_lost();
	board.connect_at = -1;
}

static bool can_connect_cloud(void)
{
	return identity_settings_get() != NULL && fake.private_key && fake.certificate;
}

/* main.c's on_tick(): the watchdog and the trial, the cloud's retry, the update's tick. */
static void on_tick(void)
{
	health_feed();

	if (fake.link_up && !fake.cloud_connected && board.connect_at < 0 && can_connect_cloud()) {
		board.connect_at = sim_now_ms() + SIM_CONNECT_MS;
	}

	ota_on_tick();
	bt_ota_on_tick();
	bt_offline_on_tick();
	update_ui();
	console_cmd_tick();

	if (ota_take_changed()) {
		publish_report();
	}
#if defined(SIM_OWN)
	mflt_on_tick();
#endif
}

static void send_output(void)
{
	sim_serial(fake.echo + board.echo_sent, strlen(fake.echo + board.echo_sent));
	board.echo_sent = strlen(fake.echo);
	sim_serial(fake.output + board.output_sent, strlen(fake.output + board.output_sent));
	board.output_sent = strlen(fake.output);
	sim_serial(fake.events + board.events_sent, strlen(fake.events + board.events_sent));
	board.events_sent = strlen(fake.events);
#if defined(SIM_OWN)
	/* The board log's lines (cloud_events_add()), as "tag|text" lines: the heartbeat's among them. */
	while (strchr(fake.cloud_events + board.cloud_events_sent, '\n') != NULL) {
		const char *line = fake.cloud_events + board.cloud_events_sent;
		const char *end = strchr(line, '\n');
		const char *bar = memchr(line, '|', (size_t)(end - line));
		cJSON *fields = cJSON_CreateObject();

		if (bar != NULL) {
			char tag[32];
			char text[256];

			(void)snprintf(tag, sizeof(tag), "%.*s", (int)(bar - line), line);
			(void)snprintf(text, sizeof(text), "%.*s", (int)(end - bar - 1), bar + 1);
			cJSON_AddStringToObject(fields, "tag", tag);
			cJSON_AddStringToObject(fields, "text", text);
		}
		cJSON_AddBoolToObject(fields, "cloud_connected", fake.cloud_connected);
		sim_emit("board_log", fields);
		board.cloud_events_sent = (size_t)(end - fake.cloud_events) + 1;
	}
#endif

	if (board.output_sent > FAKE_OUTPUT_MAX / 2 || board.events_sent > FAKE_OUTPUT_MAX / 2 ||
	    board.echo_sent > FAKE_OUTPUT_MAX / 2) {
		fake_clear_log();
		board.echo_sent = 0;
		board.output_sent = 0;
		board.events_sent = 0;
#if defined(SIM_OWN)
		board.cloud_events_sent = 0;
#endif
	}
}

static void watch_leds(void)
{
	for (int i = 0; i < 4; i++) {
		int on = host_gpio_value[i] != 0;

		if (on != board.leds[i]) {
			board.leds[i] = on;
			if (board.watch_leds) {
				cJSON *fields = cJSON_CreateObject();

				cJSON_AddNumberToObject(fields, "n", i + 1);
				cJSON_AddBoolToObject(fields, "on", on);
				sim_emit("led", fields);
			}
		}
	}
}

/* ---- boot and restart ------------------------------------------------------------------------------ */

/* What a reset clears: the RAM of every module here, the queue, the timers, the links. */
static void clear_ram(void)
{
	/* The download stops with the power, before the queue is emptied of what that says. */
	sim_hal_download_link_lost();
	memset(&ota, 0, sizeof(ota));
	atomic_set(&stuck_progress, 0);
	memset(&golden, 0, sizeof(golden));
	atomic_set(&current_pattern, 0x0001);
	memset(pressed_at, 0, sizeof(pressed_at));
	atomic_set(&identify_steps, 0);
	trial_active = false;
	trial_deadline = 0;
	watchdog_channel = -1;
	memset(host_gpio_value, 0, sizeof(host_gpio_value));
	sim_bt_clear_ram();
	sim_pi_clear_ram();
#if defined(SIM_OWN)
	sim_own_crash_restart();
	sim_own_restart();
#endif

	board.queue_count = 0;
	board.queue_head = 0;
	memset(board.timers, 0, sizeof(board.timers));
	board.join_at = -1;
	board.connect_at = -1;

	fake.link_up = false;
	fake.cloud_connected = false;
	fake.cloud_connecting = false;
	fake.cut_after = -1;
	fake.reboots = 0;
	fake.joins = 0;
	fake.cloud_reconnects = 0;
	sim_cloud_set_connected(false);
}

static void boot(void)
{
	enum sim_boot_result result;
	cJSON *fields;

	clear_ram();
	board.running = false;
	result = sim_hal_boot();
	if (result != SIM_BOOT_APP) {
		board.powered = result != SIM_BOOT_POWER_LOST;
		fields = cJSON_CreateObject();
		cJSON_AddStringToObject(fields, "result", result == SIM_BOOT_POWER_LOST ? "power_lost"
											: "halted");
		sim_emit("boot", fields);
		return;
	}

	board.running = true;
	board.booted_at = sim_now_ms();
	board.next_tick = board.booted_at + 1000;
	fake.now_ms = 0;
	fake.reset_reason = board.reset_reason != NULL ? board.reset_reason : "power on";

	fields = cJSON_CreateObject();
	cJSON_AddStringToObject(fields, "version", fw_version_running_string());
	cJSON_AddStringToObject(fields, "reason", fake.reset_reason);
	sim_emit("boot", fields);
	board.reset_reason = NULL;

	/* main.c's main(), in its order. */
#if defined(SIM_OWN)
	sim_own_reset_cause(fake.reset_reason);
	FIRMWARE(boot_diary_begin());
#endif
	FIRMWARE({
		(void)ui_init();
		(void)identity_init();
		if (device_boot() == DEVICE_BOOT_MIGRATED) {
			console_event("CONSOLE", "migrated: device id set to %s", device_id());
		}
		sim_bt_boot();
		console_cmd_init();
		console_event("app", "Cranium firmware %s", fw_version_running_string());
		console_cmd_boot_box();
		if (ota_init() != 0) {
			LOG_ERR("Update manager could not start");
		}
#if defined(SIM_OWN)
		boot_diary_stage(BOOT_DIARY_OTA_READY);
#endif
		sim_pi_boot();
		if (device_is_factory()) {
			LOG_WRN("Factory mode: send INIT|<id> on the console");
		} else if (net_has_credentials() && board.network_in_range) {
			board.join_at = sim_now_ms() + SIM_JOIN_MS;
		}
		update_ui();
	});
	send_output();
}

static void restart(void)
{
	board.restart = false;
	boot();
}

/* ---- what the protocol does with the board (sim_board.h) ---------------------------------------- */

void sim_board_reset(void)
{
	memset(&board, 0, sizeof(board));
	board.network_in_range = true;
	board.join_at = -1;
	board.connect_at = -1;
	fake_reset();
	sim_bt_reset();
	sim_pi_reset();
}

int sim_board_provision(const char *device)
{
	enum device_init_step step;

	/* What tools/provision_device.py leaves on a board: an ID, settings, Wi-Fi, a key and a certificate. */
	(void)identity_init();
	(void)device_boot();
	step = device_init_prepare(device);
	if (step == DEVICE_INIT_OK) {
		step = device_init_finish();
	}
	if (step != DEVICE_INIT_OK) {
		return -EIO;
	}
	if (identity_settings_set(SIM_ENDPOINT, SIM_URL_PREFIX) != 0 ||
	    net_credentials_set(SIM_SSID, strlen(SIM_SSID), NET_SECURITY_WPA2_PSK, SIM_PASSPHRASE,
				strlen(SIM_PASSPHRASE)) != 0) {
		return -EIO;
	}
	fake.ca_cloud = true;
	fake.ca_download = true;
	fake.certificate = true;
	fake.private_key = true;
	fake_clear_log();
	return 0;
}

void sim_board_power(bool on)
{
	if (on && !board.powered) {
		board.powered = true;
		board.reset_reason = "power on";
		boot();
	} else if (!on && board.powered) {
		/* No warning, no cleanup: the RAM is gone. */
		board.powered = false;
		board.running = false;
		clear_ram();
#if defined(SIM_OWN)
		sim_own_crash_power_lost();
#endif
		sim_emit("power", cJSON_CreateObject());
	}
}

void sim_board_reset_pin(void)
{
	if (board.powered) {
		board.reset_reason = "reset pin";
		boot();
	}
}

bool sim_board_powered(void)
{
	return board.powered;
}

bool sim_board_running(void)
{
	return board.running;
}

void sim_board_network(bool in_range)
{
	board.network_in_range = in_range;
	if (!board.running) {
		return;
	}
	if (!in_range) {
		board.join_at = -1;
		FIRMWARE(link_down());
		FIRMWARE(update_ui());
	} else if (!fake.link_up && board.join_at < 0 && net_has_credentials() && !device_is_factory()) {
		board.join_at = sim_now_ms() + SIM_JOIN_MS;
	}
}

static void step_once(void)
{
	struct sim_cloud_message message;
	int64_t now = sim_now_ms();

	fake.now_ms = k_uptime_get();

	if (board.join_at >= 0 && now >= board.join_at) {
		board.join_at = -1;
		if (board.network_in_range && net_has_credentials()) {
			fake.link_up = true;
			console_event("WIFI", "connected ip=192.168.1.42 rssi=-51");
#if defined(SIM_OWN)
			boot_diary_stage(BOOT_DIARY_NET_UP);
			mflt_on_net_up();
#endif
			if (can_connect_cloud()) {
				board.connect_at = now + SIM_CONNECT_MS;
			}
		}
	}

	if (board.connect_at >= 0 && now >= board.connect_at) {
		board.connect_at = -1;
		if (fake.link_up && can_connect_cloud()) {
			fake.cloud_connected = true;
			fake.cloud_stats.connects++;
			sim_cloud_set_connected(true);
#if defined(SIM_OWN)
			mflt_note_cloud_connected();
#endif
			on_cloud_up();
		}
	}

	while (fake.cloud_connected && sim_cloud_take(now, &message)) {
		deliver(&message);
	}

	sim_hal_download_step(SIM_STEP_MS);
	sim_pi_step();

	for (int i = 0; i < SIM_TIMERS_MAX; i++) {
		struct k_timer *timer = board.timers[i].timer;

		if (timer != NULL && now >= board.timers[i].due) {
			if (board.timers[i].period > 0) {
				board.timers[i].due += board.timers[i].period;
			} else {
				board.timers[i].timer = NULL;
			}
			timer->expiry(timer);
		}
	}
	watch_leds();

	while (board.queue_count > 0) {
		struct app_event event = board.queue[board.queue_head];

		board.queue_head = (board.queue_head + 1) % SIM_QUEUE_MAX;
		board.queue_count--;
		dispatch(&event);
	}

	if (now >= board.next_tick) {
		board.next_tick += 1000;
		on_tick();
	}

	/* What the console asked for: console_port_reboot(), a new network, a reconnect. */
	if (fake.reboots > 0) {
		fake.reboots = 0;
		board.reset_reason = "software";
		sys_reboot(SYS_REBOOT_COLD);
	}
	if (fake.joins > 0) {
		fake.joins = 0;
		link_down();
		if (board.network_in_range) {
			board.join_at = now + SIM_JOIN_MS;
		}
	}
	if (fake.cloud_reconnects > 0) {
		fake.cloud_reconnects = 0;
		cloud_down();
		if (fake.link_up && can_connect_cloud()) {
			board.connect_at = now + SIM_CONNECT_MS;
		}
	}
}

void sim_board_step(void)
{
	if (!board.running) {
		return;
	}
	FIRMWARE(step_once());
	if (board.restart) {
		restart();
	}
	if (board.running) {
		send_output();
	}
}

#if defined(SIM_OWN)
/* A usage fault at pc, through the firmware's own fatal error hook, which restarts the board. */
int sim_board_crash(uint32_t pc)
{
	if (!board.running) {
		return -EAGAIN;
	}
	FIRMWARE(sim_own_crash_usage_fault(pc));
	if (board.restart) {
		restart();
	}
	if (board.running) {
		send_output();
	}
	return 0;
}
#endif

int sim_board_step_ms(void)
{
	return SIM_STEP_MS;
}

int sim_board_button(int n, bool pressed)
{
	/* Button 1 and 2 are sw0 and sw1, INPUT_KEY_0 and INPUT_KEY_1; 3 and 4 the firmware ignores. */
	static const uint16_t codes[4] = { INPUT_KEY_0, INPUT_KEY_1, INPUT_KEY_2, 4 };
	struct input_event event = { .type = INPUT_EV_KEY };

	if (n < 1 || n > 4) {
		return -EINVAL;
	}
	if (board.held[n - 1] == pressed) {
		return -EALREADY;
	}
	board.held[n - 1] = pressed;
	if (!board.running) {
		return 0;
	}
	event.code = codes[n - 1];
	event.value = pressed ? 1 : 0;
	FIRMWARE(host_input_callback(&event, NULL));
	return 0;
}

int sim_board_console(const char *line)
{
	if (!board.running) {
		return -EAGAIN;
	}
	FIRMWARE({
		for (const char *c = line; *c != '\0'; c++) {
			console_cmd_feed(*c);
		}
		console_cmd_feed('\r');
	});
	if (board.restart) {
		restart();
	}
	if (board.running) {
		send_output();
	}
	return 0;
}

cJSON *sim_board_bluetooth(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	cJSON *volatile fields = NULL;

	FIRMWARE(fields = sim_bt_command(command, error_class, error, error_len));
	FIRMWARE(update_ui());
	if (board.restart) {
		restart();
	}
	if (board.running) {
		send_output();
	}
	return fields;
}

cJSON *sim_board_pi(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	cJSON *volatile fields = NULL;

	FIRMWARE(fields = sim_pi_command(command, error_class, error, error_len));
	if (board.restart) {
		restart();
	}
	if (board.running) {
		send_output();
	}
	return fields;
}

void sim_board_watch_leds(bool on)
{
	board.watch_leds = on;
}

cJSON *sim_board_state(void)
{
	cJSON *state = cJSON_CreateObject();
	cJSON *leds = cJSON_AddArrayToObject(state, "leds");
	cJSON *buttons = cJSON_AddArrayToObject(state, "buttons");
	cJSON *ota_object;
	cJSON *network;

	cJSON_AddBoolToObject(state, "powered", board.powered);
	cJSON_AddBoolToObject(state, "running", board.running);
	for (int i = 0; i < 4; i++) {
		cJSON_AddItemToArray(leds, cJSON_CreateBool(board.leds[i]));
		cJSON_AddItemToArray(buttons, cJSON_CreateBool(board.held[i]));
	}
	network = cJSON_AddObjectToObject(state, "network");
	cJSON_AddBoolToObject(network, "in_range", board.network_in_range);
	cJSON_AddBoolToObject(network, "wifi", board.running && fake.link_up);
	cJSON_AddBoolToObject(network, "cloud", board.running && fake.cloud_connected);

	if (board.running) {
		const char *job = ota_job_id();

		cJSON_AddStringToObject(state, "version", fw_version_running_string());
		cJSON_AddNumberToObject(state, "uptime_ms", (double)k_uptime_get());
		cJSON_AddStringToObject(state, "device", device_id());
		cJSON_AddStringToObject(state, "thing", identity_thing_name());
		cJSON_AddBoolToObject(state, "factory", device_is_factory());
		ota_object = cJSON_AddObjectToObject(state, "ota");
		cJSON_AddStringToObject(ota_object, "state", ota_state_name());
		if (job != NULL) {
			cJSON_AddStringToObject(ota_object, "job", job);
		} else {
			cJSON_AddNullToObject(ota_object, "job");
		}
		cJSON_AddNumberToObject(ota_object, "progress", ota_progress());
		cJSON_AddStringToObject(ota_object, "last_result", ota_last_result());
		cJSON_AddStringToObject(ota_object, "last_error", ota_last_error());
		cJSON_AddBoolToObject(ota_object, "trial", health_trial_active());
	}
	cJSON_AddItemToObject(state, "bluetooth", sim_bt_state(board.running));
	if (sim_pi_level() != NULL) {
		cJSON_AddItemToObject(state, "pi", sim_pi_state(board.running));
	}
	cJSON_AddItemToObject(state, "flash", sim_hal_state());
	return state;
}
