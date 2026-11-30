/*
 * Host-side tests of main.c, net.c and stuck.c: when the board joins a network, what it says about
 * that on the console, what LED1 shows, and when it restarts itself. The real files are compiled
 * here, against a fake network stack whose events the tests raise, and fakes of the other modules.
 * The console's commands fake exactly this part, so these tests are where it gets looked at.
 *
 * What this cannot show is how the real Wi-Fi stack behaves: which events come, and when.
 */

#define CONFIG_WIFI_CREDENTIALS_MAX_ENTRIES 2
#define CONFIG_APP_CLOUD_RETRY_SECONDS      30
#define CONFIG_APP_SHADOW_INTERVAL_SECONDS  30
#define CONFIG_APP_DIAG_INTERVAL_SECONDS    300
/*
 * The light heartbeat's pace, as a board has it. The Makefile also builds this file with it off, at 0
 * (app_no_beat_tests), and at 1, 10, 30 and 60 s (app_beat_<pace>_tests).
 */
#ifndef CONFIG_APP_BEAT_INTERVAL_SECONDS
#define CONFIG_APP_BEAT_INTERVAL_SECONDS    5
#endif

#include <errno.h>
#include <setjmp.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "net.c"
#include "diag.c"

#define main cranium_main
#include "main.c"
#undef main

#if defined(CONFIG_APP_PI_DELTA)
#include "cJSON.h"
#endif

/* Log lines go nowhere on a host. This one, about the last restart, is one to see. */
#undef LOG_WRN
#define LOG_WRN(...) console_event("stuck", "WRN: " __VA_ARGS__)
#include "stuck.c"
#undef LOG_WRN
#define LOG_WRN(...) do { } while (0)

static int failures;
static int checks;

/*
 * What a full report says before its uptime, from 1.20.4: the light heartbeat's pace, which the
 * console goes by, and nothing in a build with none. Written out here for each pace the Makefile
 * builds this file at, not taken from main.c, which makes it from the option's own text.
 */
#if CONFIG_APP_BEAT_INTERVAL_SECONDS == 0
#define SAYS_BEAT ""
#elif CONFIG_APP_BEAT_INTERVAL_SECONDS == 1
#define SAYS_BEAT "\"beat\":1,"
#elif CONFIG_APP_BEAT_INTERVAL_SECONDS == 5
#define SAYS_BEAT "\"beat\":5,"
#elif CONFIG_APP_BEAT_INTERVAL_SECONDS == 10
#define SAYS_BEAT "\"beat\":10,"
#elif CONFIG_APP_BEAT_INTERVAL_SECONDS == 30
#define SAYS_BEAT "\"beat\":30,"
#elif CONFIG_APP_BEAT_INTERVAL_SECONDS == 60
#define SAYS_BEAT "\"beat\":60,"
#else
#error "test_app.c knows the light heartbeat at 1, 5, 10, 30 and 60 s, and off: write this pace out here"
#endif

#define CHECK(condition)                                                                     \
	do {                                                                                 \
		checks++;                                                                    \
		if (!(condition)) {                                                          \
			failures++;                                                          \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);         \
		}                                                                            \
	} while (0)

#define CHECK_TEXT(actual, expected)                                                         \
	do {                                                                                 \
		const char *actual_ = (actual);                                              \
		checks++;                                                                    \
		if (strcmp(actual_, (expected)) != 0) {                                      \
			failures++;                                                          \
			printf("FAIL %s:%d: \"%s\", expected \"%s\"\n", __FILE__, __LINE__,  \
			       actual_, (expected));                                         \
		}                                                                            \
	} while (0)

static struct {
	/* The board, as the other modules would have it. */
	enum device_boot boot_result;
	bool factory;
	bool has_settings;
	enum ota_state ota;
	bool cloud_up;
	int factory_resets;
	int reboots;
	int panics;
	int ota_buttons;
	int watchdog_feeds;
	enum ui_state ui;
	char console[2048];
	bool private_key;
	bool certificate;
	bool trial;
	bool cloud_connecting;
	int cloud_connects;
	int cloud_disconnects;
	int cloud_inits;
	uint32_t update_progress;

	/* What had happened by the time of the restart. */
	int reboot_type;
	int panics_at_reboot;
	int writes_at_reboot;
	bool stuck_line_at_write;

	/* The network stack. */
	struct net_mgmt_event_callback *callbacks[4];
	int callback_count;
	bool network_stored;
	enum wifi_security_type link_security;
	bool has_address;
	int connect_requests;
	int disconnect_requests;
	int connect_result;
	/* What a join would use: what is stored by then. See connect_requests. */
	char stored_ssid[33];
	char joined_ssid[33];
	/* hostap waits up to 5 s for the disconnect, inside the request. */
	int64_t disconnect_takes_ms;
	int shadow_reports;
	char last_report[CLOUD_REPORTED_MAX];
	/* What cloud_shadow_report() answers for a full report: counted all the same, sent or not. */
	int report_result;
	/* The diagnostics report goes through the same call, and is counted apart. */
	int diag_reports;
	char last_diag[DIAG_REPORT_MAX];
	/* So does the light heartbeat, from 1.20.4: the uptime alone. Counted apart, sent or not. */
	int beats;
	char last_beat[48];
	int beat_result;
	/* When the uptime last went out, in a full report or alone, and the longest wait between two. */
	bool uptime_said;
	int64_t uptime_said_ms;
	int64_t longest_quiet_ms;
	int fault_ticks;
	/* A report that waited for its PUBACK: app_restart()'s, from 1.14.0. */
	int acked_reports;
	int32_t ack_wait_ms;
	int ack_result;
	/* What had happened by the time of it: lines flushed, restarts, and the connection. */
	int flushes_at_ack;
	int reboots_at_ack;
	int disconnects_at_ack;
	bool ota_changed;
	int up_requests;
	int up_result;
	/*
	 * conn_mgr's thread holds conn_mgr_mon_lock and the binding's lock, and waits for the
	 * supplicant in net_l2_wifi_init(). What takes one of those would never return on a board.
	 */
	bool conn_mgr_thread_waits;
	const struct wifi_status *event_info;
#if defined(CONFIG_APP_BT_OTA)
	enum wifi_iface_state wifi_state;
	int status_result;
#endif
} board;

/* What survives a restart, and the time since the last one. See boot() and boot_again(). */
static struct {
	bool present;
	struct stuck_record record;
	int writes;
	int erases;
	/* What store_read() returns. It fills the buffer first, as a read of the wrong size does. */
	int read_result;
	bool write_fails;
} stored;
static int64_t uptime_ms;
/* What conn_mgr_all_if_up() says from the start of the next boot on. */
static int up_result_at_boot;
/* The supplicant is not ready by the time main() starts, on the next boots. */
static bool supplicant_late;

static jmp_buf out_of_the_event_loop;

/* ---- the kernel ----------------------------------------------------------------- */

int k_msgq_put(struct k_msgq *queue, const void *message, k_timeout_t timeout)
{
	ARG_UNUSED(timeout);

	if (queue->used == queue->capacity) {
		return -ENOMSG;
	}

	memcpy(queue->buffer + queue->used * queue->message_size, message, queue->message_size);
	queue->used++;
	return 0;
}

int k_msgq_get(struct k_msgq *queue, void *message, k_timeout_t timeout)
{
	ARG_UNUSED(timeout);

	/* Nothing to do: back to the test, as the real loop would go to sleep. */
	if (queue->used == 0) {
		longjmp(out_of_the_event_loop, 1);
	}

	memcpy(message, queue->buffer, queue->message_size);
	queue->used--;
	memmove(queue->buffer, queue->buffer + queue->message_size,
		queue->used * queue->message_size);
	return 0;
}

void k_timer_start(struct k_timer *timer, k_timeout_t duration, k_timeout_t period)
{
	ARG_UNUSED(timer);
	ARG_UNUSED(duration);
	ARG_UNUSED(period);
}

int32_t k_msleep(int32_t ms)
{
	ARG_UNUSED(ms);
	return 0;
}

long long k_uptime_get(void)
{
	return uptime_ms;
}

void k_oops(void)
{
}

void host_log_panic(void)
{
	board.panics++;
}

void sys_reboot(int type)
{
	board.reboot_type = type;
	board.reboots++;
	board.panics_at_reboot = board.panics;
	board.writes_at_reboot = stored.writes;
}

/* ---- the network stack ---------------------------------------------------------- */

void net_mgmt_init_event_callback(struct net_mgmt_event_callback *callback,
				  void (*handler)(struct net_mgmt_event_callback *callback,
						  uint64_t event, struct net_if *iface),
				  uint64_t mask)
{
	callback->handler = handler;
	callback->mask = mask;
}

void net_mgmt_add_event_callback(struct net_mgmt_event_callback *callback)
{
	board.callbacks[board.callback_count++] = callback;
}

/* Only those who asked for an event get it, as on the real thing. */
static void raise_event(uint64_t event, const struct wifi_status *info)
{
	for (int i = 0; i < board.callback_count; i++) {
		if (board.callbacks[i]->mask & event) {
			board.callbacks[i]->info = info;
			board.callbacks[i]->handler(board.callbacks[i], event, NULL);
		}
	}
}

int net_mgmt(enum net_request request, struct net_if *iface, void *data, size_t length)
{
	ARG_UNUSED(iface);
	ARG_UNUSED(length);

	if (request == NET_REQUEST_WIFI_DISCONNECT) {
		board.disconnect_requests++;
		uptime_ms += board.disconnect_takes_ms;
	} else {
		struct wifi_iface_status *status = data;

		strcpy(status->ssid, "MyNetwork");
		status->security = board.link_security;
		status->rssi = -51;
#if defined(CONFIG_APP_BT_OTA)
		status->state = board.wifi_state;
		return board.status_result;
#endif
	}

	return 0;
}

int conn_mgr_all_if_up(bool skip_ignored)
{
	/* skip_ignored looks at what is ignored under conn_mgr_mon_lock. False goes straight on. */
	CHECK(!skip_ignored || !board.conn_mgr_thread_waits);
	board.up_requests++;
	return board.up_result;
}

int conn_mgr_all_if_connect(bool skip_ignored)
{
	/* Whatever it is given, it ends up at the binding's lock. */
	ARG_UNUSED(skip_ignored);
	CHECK(!board.conn_mgr_thread_waits);
	board.connect_requests++;
	strcpy(board.joined_ssid, board.stored_ssid);
	return board.connect_result;
}

struct net_if *net_if_get_first_wifi(void)
{
	static struct net_if iface;

	return &iface;
}

struct net_linkaddr *net_if_get_link_addr(struct net_if *iface)
{
	static struct net_linkaddr link = { { 0x02, 0x00, 0x00, 0x00, 0x00, 0x01 }, 6 };

	ARG_UNUSED(iface);
	return &link;
}

struct net_in_addr *net_if_ipv4_get_global_addr(struct net_if *iface, enum net_addr_state state)
{
	static struct net_in_addr address = { { 192, 168, 1, 42 } };

	ARG_UNUSED(iface);
	ARG_UNUSED(state);
	return board.has_address ? &address : NULL;
}

char *net_addr_ntop(int family, const void *address, char *buffer, size_t size)
{
	const uint8_t *bytes = address;

	ARG_UNUSED(family);
	snprintf(buffer, size, "%d.%d.%d.%d", bytes[0], bytes[1], bytes[2], bytes[3]);
	return buffer;
}

bool wifi_credentials_is_empty(void)
{
	return !board.network_stored;
}

void wifi_credentials_for_each_ssid(void (*callback)(void *arg, const char *ssid, size_t length),
				    void *arg)
{
	if (board.network_stored) {
		callback(arg, "MyNetwork", 9);
	}
}

int wifi_credentials_delete_all(void)
{
	board.network_stored = false;
	board.stored_ssid[0] = '\0';
	return 0;
}

int wifi_credentials_set_personal(const char *ssid, size_t ssid_length,
				  enum wifi_security_type type, const uint8_t *bssid,
				  size_t bssid_length, const char *password,
				  size_t password_length, uint32_t flags, uint8_t channel,
				  uint32_t timeout)
{
	ARG_UNUSED(type);
	ARG_UNUSED(bssid);
	ARG_UNUSED(bssid_length);
	ARG_UNUSED(password);
	ARG_UNUSED(password_length);
	ARG_UNUSED(flags);
	ARG_UNUSED(channel);
	ARG_UNUSED(timeout);
	board.network_stored = true;
	snprintf(board.stored_ssid, sizeof(board.stored_ssid), "%.*s", (int)ssid_length, ssid);
	return 0;
}

int wifi_credentials_get_by_ssid_personal_struct(const char *ssid, size_t length,
						 struct wifi_credentials_personal *stored)
{
	ARG_UNUSED(ssid);
	ARG_UNUSED(length);
	stored->header.type = WIFI_SECURITY_TYPE_PSK;
	return 0;
}

int wifi_credentials_delete_by_ssid(const char *ssid, size_t length)
{
	ARG_UNUSED(ssid);
	ARG_UNUSED(length);
	return 0;
}

/* ---- the other modules ---------------------------------------------------------- */

void console_event(const char *tag, const char *format, ...)
{
	size_t used = strlen(board.console);
	va_list args;

	used += (size_t)snprintf(board.console + used, sizeof(board.console) - used, "[%s] ", tag);
	va_start(args, format);
	used += (size_t)vsnprintf(board.console + used, sizeof(board.console) - used, format, args);
	va_end(args);
	snprintf(board.console + used, sizeof(board.console) - used, "\n");
}

void console_start(void)
{
}

enum device_boot device_boot(void)
{
	return board.boot_result;
}

bool device_is_factory(void)
{
	return board.factory;
}

/* The board's own ID, as INIT or SET_ID left it. */
static char fake_device_id[33] = "fe5b26c0c5b1dcd7";

const char *device_id(void)
{
	return fake_device_id;
}

/* The same rule as device.c's: 1 to 32 letters and digits. */
bool device_id_valid(const char *id)
{
	size_t length = 0;

	for (; id[length] != '\0'; length++) {
		char c = id[length];

		if (length == 32 || !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) {
			return false;
		}
	}
	return length > 0;
}

int factory_reset(void)
{
	board.factory_resets++;
	return 0;
}

int identity_init(void)
{
	return 0;
}

const char *identity_thing_name(void)
{
	return "cranium-fe5b26c0c5b1dcd7";
}

const struct identity_settings *identity_settings_get(void)
{
	static const struct identity_settings settings;

	return board.has_settings ? &settings : NULL;
}

int health_init(void)
{
	return 0;
}

void health_feed(void)
{
	board.watchdog_feeds++;
}

bool health_trial_active(void)
{
	return board.trial;
}

bool factory_has_private_key(void)
{
	return board.private_key;
}

bool factory_has_certificate(void)
{
	return board.certificate;
}

int store_read(enum store_id id, void *data, size_t size)
{
	CHECK(id == STORE_STUCK);
	CHECK(size == sizeof(stored.record));

	/* What is in the buffer after a failed read means nothing, however good it looks. */
	if (stored.read_result != 0) {
		const struct stuck_record looks_good = { .magic = STUCK_RECORD_MAGIC,
							 .count = STUCK_COUNT_MAX,
							 .reason = STUCK_REASON_WIFI_SILENT };

		memcpy(data, &looks_good, size);
		return stored.read_result;
	}

	if (!stored.present) {
		return -ENOENT;
	}

	memcpy(data, &stored.record, size);
	return 0;
}

int store_write(enum store_id id, const void *data, size_t size)
{
	CHECK(id == STORE_STUCK);
	CHECK(size == sizeof(stored.record));
	stored.writes++;
	board.stuck_line_at_write = strstr(board.console, "[STUCK] restarting") != NULL;

	if (stored.write_fails) {
		return -EIO;
	}

	memcpy(&stored.record, data, size);
	stored.present = true;
	return 0;
}

int store_erase(enum store_id id)
{
	CHECK(id == STORE_STUCK);
	stored.erases++;
	stored.present = false;
	return 0;
}

int ui_init(void)
{
	return 0;
}

void ui_set_state(enum ui_state state)
{
	board.ui = state;
}

const char *fw_version_running_string(void)
{
	return "1.3.0+0";
}

int cloud_init(void)
{
	board.cloud_inits++;
	return 0;
}

void cloud_connect(void)
{
	board.cloud_connects++;
	board.cloud_connecting = true;
}

bool cloud_is_connecting(void)
{
	return board.cloud_connecting;
}

/* The library's CLOUD_DOWN that follows is for a test to post: see test_a_reconnect_from_the_console(). */
void cloud_disconnect(void)
{
	board.cloud_disconnects++;
	board.cloud_up = false;
}

bool cloud_is_connected(void)
{
	return board.cloud_up;
}

/* src/cloud/cloud_events.h, which test_cloud_events.c tests: when the main loop calls it. */
static struct {
	int ups;
	int downs;
	int sends;
	int flushes;
	int reports_at_flush;
} events;

void cloud_events_on_cloud_up(void)
{
	events.ups++;
}

void cloud_events_on_cloud_down(void)
{
	events.downs++;
}

void cloud_events_send(void)
{
	events.sends++;
}

void cloud_events_flush(void)
{
	events.flushes++;
	events.reports_at_flush = board.shadow_reports;
}

/* src/cloud/location.h, which test_location.c tests: when the main loop calls it. */
static struct {
	int inits;
	int ticks;
	int downs;
} location;

void location_init(void)
{
	location.inits++;
}

void location_on_tick(void)
{
	location.ticks++;
}

void location_on_cloud_down(void)
{
	location.downs++;
}

/* AWS IoT stamps the time it gets the uptime: what the console goes by. */
static void uptime_goes_out(void)
{
	if (board.uptime_said && uptime_ms - board.uptime_said_ms > board.longest_quiet_ms) {
		board.longest_quiet_ms = uptime_ms - board.uptime_said_ms;
	}
	board.uptime_said = true;
	board.uptime_said_ms = uptime_ms;
}

int cloud_shadow_report(const char *reported_json)
{
	if (strncmp(reported_json, "{\"diag\":", 8) == 0) {
		strncpy(board.last_diag, reported_json, sizeof(board.last_diag) - 1);
		board.diag_reports++;
		return 0;
	}
	/* The light heartbeat starts with the uptime. A full report ends with it, or with a Pi's card. */
	if (strncmp(reported_json, "{\"uptime\":", 10) == 0) {
		strncpy(board.last_beat, reported_json, sizeof(board.last_beat) - 1);
		board.beats++;
		if (board.beat_result == 0) {
			uptime_goes_out();
		}
		return board.beat_result;
	}
	strncpy(board.last_report, reported_json, sizeof(board.last_report) - 1);
	board.shadow_reports++;
	if (board.report_result == 0) {
		uptime_goes_out();
	}
	return board.report_result;
}

int cloud_shadow_report_acked(const char *reported_json, int32_t wait_ms)
{
	strncpy(board.last_report, reported_json, sizeof(board.last_report) - 1);
	board.shadow_reports++;
	uptime_goes_out();
	board.acked_reports++;
	board.ack_wait_ms = wait_ms;
	board.flushes_at_ack = events.flushes;
	board.reboots_at_ack = board.reboots;
	board.disconnects_at_ack = board.cloud_disconnects;
	return board.ack_result;
}

#if defined(CONFIG_APP_TEST_FAULT_WIFI_DEAD)
void fault_wifi_on_tick(void)
{
	board.fault_ticks++;
}

bool ota_image_has_trailer(void)
{
	return true;
}
#endif

int cloud_jobs_request_next(void)
{
	return 0;
}

bool cloud_job_message_get(enum cloud_job_message *kind, enum ota_job_result *result,
			   const struct ota_job **job)
{
	ARG_UNUSED(kind);
	ARG_UNUSED(result);
	ARG_UNUSED(job);
	return false;
}

bool cloud_job_message_done(void)
{
	return false;
}

int ota_init(void)
{
	return 0;
}

void ota_on_cloud_up(void)
{
}

void ota_on_job_message(enum cloud_job_message kind, enum ota_job_result result,
			const struct ota_job *job)
{
	ARG_UNUSED(kind);
	ARG_UNUSED(result);
	ARG_UNUSED(job);
}

void ota_on_job_ack(char kind, uint16_t sequence, bool accepted, bool permanent)
{
	ARG_UNUSED(kind);
	ARG_UNUSED(sequence);
	ARG_UNUSED(accepted);
	ARG_UNUSED(permanent);
}

void ota_on_button(enum app_button button)
{
	ARG_UNUSED(button);
	board.ota_buttons++;
}

void ota_on_download(enum app_download_event what, int value)
{
	ARG_UNUSED(what);
	ARG_UNUSED(value);
}

void ota_on_tick(void)
{
}

#if defined(CONFIG_APP_BT_OTA)
static struct {
	bool open;
	bool takes_the_button;
	int buttons;
	bool last_physical;
	bool last_long;
	int ticks;
	enum ui_state ui;
	int passkey_inits;
} bt;

#if defined(CONFIG_APP_BT_STATIC_PASSKEY)
void bt_passkey_init(void)
{
	bt.passkey_inits++;
}
#endif

bool bt_ota_on_button(uint8_t button, bool long_press, bool physical)
{
	ARG_UNUSED(button);
	bt.buttons++;
	bt.last_physical = physical;
	bt.last_long = long_press;
	return bt.takes_the_button;
}

void bt_ota_on_tick(void)
{
	bt.ticks++;
}

bool bt_ota_is_open(void)
{
	return bt.open;
}

enum ui_state bt_ota_ui_state(void)
{
	return bt.ui;
}
#endif

enum ota_state ota_state(void)
{
	return board.ota;
}

const char *ota_state_name(void)
{
	return "idle";
}

const char *ota_job_id(void)
{
	return NULL;
}

int ota_progress(void)
{
	return 0;
}

const char *ota_last_result(void)
{
	return "none";
}

const char *ota_last_error(void)
{
	return "";
}

bool ota_take_changed(void)
{
	bool changed = board.ota_changed;

	board.ota_changed = false;
	return changed;
}

uint32_t ota_stuck_progress(void)
{
	return board.update_progress;
}

/* ---- helpers -------------------------------------------------------------------- */

/* NET_EVENT_SUPPLICANT_READY, as the network management thread hands it to a static handler. */
static void supplicant_is_ready(void)
{
	board.conn_mgr_thread_waits = false;
	supplicant_ready_handler.handler(NET_EVENT_SUPPLICANT_READY, NULL, NULL, 0,
					 supplicant_ready_handler.user_data);
}

static void run_main(enum device_boot result, bool factory, bool network, bool settings,
		     bool private_key, bool certificate)
{
	memset(&board, 0, sizeof(board));
	memset(&keys, 0, sizeof(keys));
	board.up_result = up_result_at_boot;
	event_queue.used = 0;
	uptime_ms = 0;
	atomic_set(&link_up, 0);
	atomic_set(&last_failure, 0);
	atomic_set(&wifi_answers, 0);
	atomic_set(&tick_queued, 0);
	atomic_set(&stack_ready, 0);
	atomic_set(&join_waiting, 0);
	atomic_set(&associated, 0);
	atomic_set(&association_news, 0);
	atomic_set(&link_changed_at, 0);
	atomic_set(&join_asked_at, 0);
	memset(&join, 0, sizeof(join));
	seconds_down = 0;
	cloud_retry_in = -1;
	cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS;
	cloud_reconnect_asked = false;
	last_report_ms = -REPORT_FLOOR_MS;
	reported_status[0] = '\0';
	report_due = false;
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
	uptime_sent_ms = 0;
#endif
	memset(&events, 0, sizeof(events));
	memset(&location, 0, sizeof(location));

	board.boot_result = result;
	board.factory = factory;
	board.network_stored = network;
	board.has_settings = settings;
	board.private_key = private_key;
	board.certificate = certificate;
	board.link_security = WIFI_SECURITY_TYPE_PSK;
	board.has_address = true;

	/* The handler is there from the start, so this can come before main() has done anything. */
	board.conn_mgr_thread_waits = true;
	if (!supplicant_late) {
		supplicant_is_ready();
	}

	if (setjmp(out_of_the_event_loop) == 0) {
		(void)cranium_main();
	}
}

/* Boot a board that has never restarted for being stuck, all the way into the event loop. */
static void boot(enum device_boot result, bool factory, bool network, bool settings)
{
	memset(&stored, 0, sizeof(stored));
	run_main(result, factory, network, settings, true, true);
}

/* The restart it has just decided on: what is in storage stays, and RAM does not. */
static void boot_again(void)
{
	run_main(board.boot_result, board.factory, board.network_stored, board.has_settings,
		 board.private_key, board.certificate);
}

/* What the main loop does with whatever has been posted. */
static void run_loop(void)
{
	struct app_event event;

	while (event_queue.used > 0) {
		(void)k_msgq_get(&event_queue, &event, K_NO_WAIT);
		handle(&event);
	}
}

static void ticks(int count)
{
	for (int i = 0; i < count; i++) {
		uptime_ms += MSEC_PER_SEC;
		on_tick();
		run_loop();
	}
}

static void forget_console(void)
{
	board.console[0] = '\0';
}

/* For a long time: the console's buffer here is not made for that. */
static void ticks_quietly(int count)
{
	for (int i = 0; i < count; i++) {
		ticks(1);
		forget_console();
	}
}

static void wifi_result(int status)
{
	const struct wifi_status info = { .status = status };

	raise_event(NET_EVENT_WIFI_CONNECT_RESULT, &info);
	run_loop();
}

/* ---- joining, and reporting it ---------------------------------------------------- */

/*
 * The join at boot has its result, and the link has been quiet since: nothing is under way, so a
 * request goes straight to the stack.
 */
static void join_is_over(void)
{
	wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
	ticks(JOIN_QUIET_MS / MSEC_PER_SEC);
	forget_console();
}

static void test_only_ipv4_counts_as_up(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(board.connect_requests == 1);
	forget_console();

	/*
	 * On a network with router advertisements, the IPv6 address comes first, while DHCP
	 * waits. The stack raises this event then, and not again for the IPv4 address.
	 */
	board.has_address = false;
	raise_event(NET_EVENT_L4_CONNECTED, NULL);
	raise_event(NET_EVENT_L4_IPV6_CONNECTED, NULL);
	run_loop();
	CHECK(!net_is_up());
	CHECK_TEXT(board.console, "");

	board.has_address = true;
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
	CHECK(net_is_up());
	CHECK_TEXT(board.console, "[WIFI] connected ip=192.168.1.42 rssi=-51\n");
	CHECK(cloud_retry_in >= 0);
	CHECK(board.ui == UI_CLOUD_CONNECTING);

	/* NET agrees. */
	{
		struct net_status status;

		net_status_get(&status);
		CHECK(status.connected);
		CHECK(status.stored);
		CHECK_TEXT(status.ip, "192.168.1.42");
		CHECK(status.rssi == -51);
		CHECK_TEXT(status.ssid, "MyNetwork");
		CHECK_TEXT(status.mac, "02:00:00:00:00:01");
	}

	/* Losing IPv4 is losing the network, even with IPv6 still there. */
	forget_console();
	raise_event(NET_EVENT_L4_IPV4_DISCONNECTED, NULL);
	run_loop();
	CHECK(!net_is_up());
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	CHECK(board.ui == UI_NETWORK_CONNECTING);

	/* Once only. */
	forget_console();
	raise_event(NET_EVENT_L4_IPV4_DISCONNECTED, NULL);
	run_loop();
	CHECK_TEXT(board.console, "");

	/* The line always has an address field, even if the address went already. */
	board.has_address = false;
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
	CHECK_TEXT(board.console, "[WIFI] connected ip=none rssi=-51\n");
}

static void test_a_failed_join_is_reported_once_per_attempt(void)
{
	static const struct {
		int status;
		const char *line;
	} results[] = {
		{ WIFI_STATUS_CONN_WRONG_PASSWORD, "[WIFI] failed reason=wrong password\n" },
		{ WIFI_STATUS_CONN_AP_NOT_FOUND, "[WIFI] failed reason=network not found\n" },
		{ WIFI_STATUS_CONN_TIMEOUT, "[WIFI] failed reason=timeout\n" },
		{ -ETIMEDOUT, "[WIFI] failed reason=timeout\n" },
		{ WIFI_STATUS_CONN_FAIL, "[WIFI] failed reason=connection failed\n" },
	};

	for (size_t i = 0; i < ARRAY_SIZE(results); i++) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		forget_console();
		wifi_result(results[i].status);
		CHECK_TEXT(board.console, results[i].line);
		CHECK(!net_is_up());
	}

	/* The stack retries by itself, and the same reason can come many times. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	forget_console();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n");

	/* A new attempt may say it again. */
	(void)net_connect();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n"
				  "[WIFI] failed reason=wrong password\n");

	/* A retry is a new attempt from when it is asked for, also if it is held for a while. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(RETRY_SECONDS - 1);
	forget_console();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n");
	ticks(1);
	CHECK(join_pending(&join));
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n"
				  "[WIFI] failed reason=wrong password\n");

	/* Success is not a failure. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	forget_console();
	wifi_result(0);
	CHECK_TEXT(board.console, "");

	/* A request the stack refused outright. Not at once: the result was just now. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
	forget_console();
	board.connect_result = -EIO;
	(void)net_connect();
	run_loop();
	CHECK_TEXT(board.console, "");
	ticks(JOIN_QUIET_MS / MSEC_PER_SEC);
	CHECK_TEXT(board.console, "[WIFI] failed reason=request refused\n");

	/* A network that talked us down to a security mode that is not allowed gets left. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	forget_console();
	board.link_security = WIFI_SECURITY_TYPE_NONE;
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
	CHECK(!net_is_up());
	CHECK(board.disconnect_requests == 1);
	CHECK_TEXT(board.console, "[WIFI] failed reason=security mode not allowed\n");
}

static void test_silence_from_the_stack_is_a_failure_too(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	forget_console();

	ticks(RETRY_SECONDS - 1);
	CHECK_TEXT(board.console, "");
	CHECK(board.connect_requests == 1);

	ticks(1);
	CHECK_TEXT(board.console, "[WIFI] failed reason=no answer\n");
	CHECK(board.connect_requests == 2);

	/* With a reason on record there is nothing to add, and it tries again all the same. */
	forget_console();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	forget_console();
	ticks(RETRY_SECONDS);
	CHECK_TEXT(board.console, "");
	CHECK(board.connect_requests == 3);

	/* Up, it stops trying. */
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 3);
}

static void test_clearing_the_network_disconnects(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
	forget_console();

	CHECK(net_credentials_clear() == 0);
	CHECK(board.disconnect_requests == 1);
	CHECK(!net_has_credentials());

	/* The stack then tells that the link is gone. */
	raise_event(NET_EVENT_L4_IPV4_DISCONNECTED, NULL);
	run_loop();
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	CHECK(board.ui == UI_UNPROVISIONED);

	/* And no more attempts without a network. */
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 1);
}

/* ---- factory mode, and what the board does at boot ---------------------------------- */

static void test_factory_mode_stays_off_the_network(void)
{
	/* Even with a network left in storage, as after a power cut during a reset. */
	boot(DEVICE_BOOT_FACTORY, true, true, false);
	CHECK(board.connect_requests == 0);
	CHECK(board.ui == UI_FACTORY);

	/* The loop keeps running and feeding the watchdog, and it does not retry. */
	ticks(RETRY_SECONDS * 3);
	CHECK(board.connect_requests == 0);
	CHECK(board.watchdog_feeds == RETRY_SECONDS * 3);
	CHECK_TEXT(board.console, "");
	CHECK(board.ui == UI_FACTORY);

	/* Its LED is not the one of a board that is merely not provisioned. */
	boot(DEVICE_BOOT_OPERATING, false, false, false);
	CHECK(board.ui == UI_UNPROVISIONED);
	CHECK(UI_FACTORY != UI_UNPROVISIONED);
}

static void test_the_board_joins_at_boot_whenever_a_network_is_stored(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(board.connect_requests == 1);
	CHECK(board.ui == UI_NETWORK_CONNECTING);

	/* Also without cloud settings yet. */
	boot(DEVICE_BOOT_OPERATING, false, true, false);
	CHECK(board.connect_requests == 1);
	CHECK(board.ui == UI_UNPROVISIONED);

	/* And after a migration, or storage that could not be read. */
	boot(DEVICE_BOOT_MIGRATED, false, true, true);
	CHECK(board.connect_requests == 1);
	CHECK_TEXT(board.console, "[CONSOLE] migrated: device id set to fe5b26c0c5b1dcd7\n");

	boot(DEVICE_BOOT_MIGRATION_FAILED, false, true, true);
	CHECK(board.connect_requests == 1);

	boot(DEVICE_BOOT_UNREADABLE, false, true, true);
	CHECK(board.connect_requests == 1);
	CHECK(board.ui == UI_NETWORK_CONNECTING);

	/* Nothing stored: nothing to join. */
	boot(DEVICE_BOOT_OPERATING, false, false, true);
	CHECK(board.connect_requests == 0);

	/* The WIFI command's event, on a board where nothing has happened for a while. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
	run_loop();
	CHECK(board.connect_requests == 2);
}

static void test_button_2(void)
{
	const struct app_event long_press = {
		.type = APP_EVENT_BUTTON,
		.button = { .id = APP_BUTTON_2, .long_press = true },
	};
	const struct app_event short_press = {
		.type = APP_EVENT_BUTTON,
		.button = { .id = APP_BUTTON_2, .long_press = false },
	};

	/* A long press resets and restarts, whatever factory_reset() returned. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(app_event_post(&long_press) == 0);
	run_loop();
	CHECK(board.factory_resets == 1);
	CHECK(board.reboots == 1);

	/* Not during an update. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.ota = OTA_TESTING;
	CHECK(app_event_post(&long_press) == 0);
	run_loop();
	CHECK(board.factory_resets == 0);
	CHECK(board.reboots == 0);

	/* A short press is for the update logic. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(app_event_post(&short_press) == 0);
	run_loop();
	CHECK(board.factory_resets == 0);
	CHECK(board.ota_buttons == 1);
}

#if defined(CONFIG_APP_BT_OTA)
static void test_a_button_goes_to_bluetooth_first(void)
{
	const struct app_event press = {
		.type = APP_EVENT_BUTTON,
		.button = { .id = APP_BUTTON_2, .long_press = true, .physical = true },
	};

	memset(&bt, 0, sizeof(bt));

	/* Taken: holding Button 2 with a window open must not be the factory reset. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	bt.takes_the_button = true;
	CHECK(app_event_post(&press) == 0);
	run_loop();
	CHECK(bt.buttons == 1);
	CHECK(bt.last_physical);
	CHECK(bt.last_long);
	CHECK(board.factory_resets == 0);
	CHECK(board.ota_buttons == 0);

	/* Not taken: everything is as it was. */
	bt.takes_the_button = false;
	CHECK(app_event_post(&press) == 0);
	run_loop();
	CHECK(bt.buttons == 2);
	CHECK(board.factory_resets == 1);
}

#if defined(CONFIG_APP_BT_STATIC_PASSKEY)
/* #199: the stored passkey was never read at boot, so STATUS said "unset" after every restart. */
static void test_every_boot_reads_the_board_s_own_passkey(void)
{
	memset(&bt, 0, sizeof(bt));

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(bt.passkey_inits == 1);

	boot_again();
	CHECK(bt.passkey_inits == 2);

	/* In factory mode as well: BT_PASSKEY can be stored before INIT. */
	boot(DEVICE_BOOT_OPERATING, true, false, false);
	CHECK(bt.passkey_inits == 3);
}
#endif

static void test_what_the_tick_and_led1_do_for_bluetooth(void)
{
	memset(&bt, 0, sizeof(bt));
	boot(DEVICE_BOOT_OPERATING, false, true, true);

	ticks(1);
	CHECK(bt.ticks == 1);
	CHECK(board.ui != UI_BT_WINDOW);

	bt.open = true;
	bt.ui = UI_BT_WINDOW;
	ticks(1);
	CHECK(board.ui == UI_BT_WINDOW);

	bt.open = false;
	ticks(1);
	CHECK(board.ui != UI_BT_WINDOW);
	memset(&bt, 0, sizeof(bt));
}

static void test_the_wifi_stack_answers_or_it_does_not(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	atomic_set(&wifi_answers, 0);
	CHECK(!net_wifi_answered());

	/* A failure is an answer: it took the driver, its firmware and the supplicant to say so. */
	wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
	CHECK(net_wifi_answered());
}

static void test_associated_is_what_the_wifi_stack_says_now(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);

	board.status_result = 0;
	board.wifi_state = WIFI_STATE_DISCONNECTED;
	CHECK(!net_wifi_associated());
	board.wifi_state = WIFI_STATE_SCANNING;
	CHECK(!net_wifi_associated());
	board.wifi_state = WIFI_STATE_ASSOCIATING;
	CHECK(!net_wifi_associated());

	/* Associated with no address, as on a network whose DHCP gives none: no L4 event comes. */
	board.wifi_state = WIFI_STATE_ASSOCIATED;
	CHECK(net_wifi_associated());
	CHECK(!net_is_up());
	board.wifi_state = WIFI_STATE_COMPLETED;
	CHECK(net_wifi_associated());
	CHECK(!net_is_up());

	/* A stack that cannot say counts as Wi-Fi being there, so that no person can vouch for it. */
	board.wifi_state = WIFI_STATE_DISCONNECTED;
	board.status_result = -EIO;
	CHECK(net_wifi_associated());
	board.status_result = 0;
}
#endif

/* ---- a board that is stuck ---------------------------------------------------------- */

#define WIFI_SILENT STUCK_WIFI_SILENT_SECONDS
#define NO_CLOUD    STUCK_NO_CLOUD_SECONDS
#define STALL       STUCK_UPDATE_STALL_SECONDS
#define HOURS       3600

static void link_comes_up(void)
{
	raise_event(NET_EVENT_L4_IPV4_CONNECTED, NULL);
	run_loop();
}

static void link_goes_down(void)
{
	raise_event(NET_EVENT_L4_IPV4_DISCONNECTED, NULL);
	run_loop();
}

/* The restart went as the trial's does: a line, the record, the log flushed, and then the reset. */
static void check_restart(const char *line, uint8_t count, enum stuck_reason reason)
{
	CHECK(board.reboots == 1);
	CHECK(board.reboot_type == SYS_REBOOT_COLD);
	CHECK(strstr(board.console, line) != NULL);
	CHECK(board.panics_at_reboot == 1);
	CHECK(board.writes_at_reboot == stored.writes);
	CHECK(stored.writes == 0 || board.stuck_line_at_write);
	CHECK(stored.present);
	CHECK(stored.record.magic == STUCK_RECORD_MAGIC);
	CHECK(stored.record.count == count);
	CHECK(stored.record.reason == reason);
}

/*
 * The hang on firmware 1.5.0, on the real main loop. WIFI goes in during the second the board has
 * joined. The link is gone 4 seconds later, and the stack never says another word. net_tick() goes
 * on asking every 30 s and prints `no answer`, so the console looks alive.
 */
static void test_the_incident_on_the_main_loop(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	link_comes_up();
	CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
	run_loop();
	ticks(4);
	forget_console();
	link_goes_down();

	ticks(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	CHECK(strstr(board.console, "[WIFI] failed reason=no answer\n") != NULL);
	CHECK(strstr(board.console, "[STUCK]") == NULL);
	CHECK(board.connect_requests >= 4);

	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);
	CHECK(stuck_count() == 1);
	CHECK(stored.writes == 1);

	/* It does not go on deciding: on the board nothing runs after this. */
	ticks(5);
	CHECK(board.reboots == 1);
	CHECK(stored.writes == 1);

	/* The next boot says what happened, and the stack answers again. */
	boot_again();
	CHECK_TEXT(board.console,
		   "[stuck] WRN: Restarted earlier for being stuck: reason=wifi_silent count=1\n");
	CHECK(stuck_count() == 1);
	ticks(14);
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
}

static void test_a_missing_hotspot_never_restarts_the_board(void)
{
	static const int reasons[] = { WIFI_STATUS_CONN_AP_NOT_FOUND, WIFI_STATUS_CONN_WRONG_PASSWORD,
				       WIFI_STATUS_CONN_TIMEOUT, -ETIMEDOUT, WIFI_STATUS_CONN_FAIL };

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	for (int second = 0; second < 12 * HOURS; second += 20) {
		ticks_quietly(19);
		wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
		ticks_quietly(1);
		CHECK(board.reboots == 0);
	}
	CHECK(board.connect_requests > 1000);
	CHECK(stored.writes == 0);

	/* The same for anything else the stack can say, and when it says it again it counts again. */
	for (size_t i = 0; i < ARRAY_SIZE(reasons); i++) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		for (int second = 0; second < HOURS; second += WIFI_SILENT - 1) {
			ticks_quietly(WIFI_SILENT - 2);
			wifi_result(reasons[i]);
			ticks_quietly(1);
			CHECK(board.reboots == 0);
		}
	}

	/* And after hours of that, silence is silence. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	for (int second = 0; second < HOURS; second += 20) {
		ticks_quietly(19);
		wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
		ticks_quietly(1);
	}
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);
}

static void test_a_request_the_stack_refuses_is_silence(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.connect_result = -EIO;
	ticks(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	CHECK(strstr(board.console, "[WIFI] failed reason=request refused\n") != NULL);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);
}

/*
 * The fake stops a test that takes one of the locks that conn_mgr's thread holds while it waits for
 * the supplicant, where the board would never come back from the call.
 */
static void test_a_chip_that_does_not_come_up_leaves_the_main_loop_running(void)
{
	/*
	 * The interface did not start, so no ADMIN_UP event was raised and the supplicant never gets
	 * ready. conn_mgr_all_if_up() fails, in net_init() and in net_connect().
	 */
	supplicant_late = true;
	up_result_at_boot = -EIO;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	up_result_at_boot = 0;
	supplicant_late = false;

	CHECK(board.connect_requests == 0);
	CHECK(board.up_requests == 2);
	/* The interface can still come up later, and then the cloud has to be there to connect to. */
	CHECK(board.cloud_inits == 1);
	run_loop();
	CHECK(strstr(board.console, "[WIFI] failed reason=request refused\n") != NULL);

	ticks(WIFI_SILENT - 1);
	CHECK(board.connect_requests == 0);
	CHECK(board.watchdog_feeds == WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);

	/* When it does come up, it joins, as if nothing had happened. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(board.up_requests == 2);
	CHECK(board.connect_requests == 1);

	/* Somebody else just got it up: that is not a failure. */
	join_is_over();
	board.up_result = -EALREADY;
	CHECK(net_connect() == 0);
	CHECK(board.connect_requests == 2);
}

static void test_a_supplicant_that_never_gets_ready_leaves_the_main_loop_running(void)
{
	/* The interface did start, by itself or for net_init(), and that is as far as it got. */
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	supplicant_late = false;

	CHECK(board.connect_requests == 0);
	CHECK(board.cloud_inits == 1);

	/* Nothing has been refused, so nothing says so. net_tick() speaks up when its time comes. */
	run_loop();
	CHECK_TEXT(board.console, "");
	ticks(29);
	CHECK_TEXT(board.console, "");
	ticks(1);
	CHECK(strstr(board.console, "[WIFI] failed reason=no answer\n") != NULL);
	CHECK(strstr(board.console, "request refused") == NULL);

	ticks(WIFI_SILENT - 31);
	CHECK(board.connect_requests == 0);
	CHECK(board.watchdog_feeds == WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);
}

static void test_a_healthy_chip_joins_when_the_supplicant_is_ready(void)
{
	/* It takes a while, as on any boot. Nothing about that is a failure, and nothing says so. */
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	supplicant_late = false;
	CHECK(net_connect() == -EAGAIN);
	CHECK(board.connect_requests == 0);
	ticks(5);
	CHECK(board.connect_requests == 0);
	CHECK(board.watchdog_feeds == 5);
	CHECK_TEXT(board.console, "");

	/* The join starts as soon as it is, once. */
	supplicant_is_ready();
	CHECK(event_queue.used == 1);
	run_loop();
	CHECK(board.connect_requests == 1);
	join_is_over();
	CHECK(net_connect() == 0);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.console, "");

	/* Ready again, after the driver's recovery: nobody is waiting, so nothing joins for it. */
	supplicant_is_ready();
	CHECK(event_queue.used == 0);

	/* It was ready before main() got here: the join at boot is the only one. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(board.connect_requests == 1);
	CHECK(event_queue.used == 0);
	CHECK(atomic_get(&join_waiting) == 0);

	/* A network that goes in meanwhile gets one join as well. */
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, false, true);
	supplicant_late = false;
	board.network_stored = true;
	CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
	run_loop();
	CHECK(board.connect_requests == 0);
	supplicant_is_ready();
	run_loop();
	CHECK(board.connect_requests == 1);

	/* Nothing to join, or factory mode: being ready starts nothing. */
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, false, true);
	supplicant_is_ready();
	CHECK(event_queue.used == 0);
	boot(DEVICE_BOOT_FACTORY, true, true, true);
	supplicant_is_ready();
	CHECK(event_queue.used == 0);
	supplicant_late = false;

	/* The handler listens for this event, and any other does nothing. */
	CHECK(supplicant_ready_handler.event_mask == NET_EVENT_SUPPLICANT_READY);
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	supplicant_late = false;
	supplicant_ready_handler.handler(NET_EVENT_WIFI_CONNECT_RESULT, NULL, NULL, 0, NULL);
	CHECK(atomic_get(&stack_ready) == 0);
	CHECK(event_queue.used == 0);
}

static void test_what_stands_in_the_way_of_a_restart(void)
{
	/* Factory mode: off the network, and no timer has any reason to run. */
	boot(DEVICE_BOOT_FACTORY, true, true, true);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);
	CHECK(board.connect_requests == 0);
	CHECK(board.watchdog_feeds == NO_CLOUD * 2);

	/* No network stored. */
	boot(DEVICE_BOOT_OPERATING, false, false, true);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);
	CHECK(board.connect_requests == 0);

	/* A network, a key and a certificate, and no cloud settings. It could not connect ever. */
	boot(DEVICE_BOOT_OPERATING, false, true, false);
	CHECK(board.private_key && board.certificate);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);

	/* The key is there, and the signed certificate is still to come after KEYGEN. */
	run_main(DEVICE_BOOT_OPERATING, false, true, true, true, false);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);

	/* A certificate, and no key. */
	run_main(DEVICE_BOOT_OPERATING, false, true, true, false, true);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);

	/* Neither of them: it could not get to the cloud anyway. */
	run_main(DEVICE_BOOT_OPERATING, false, true, true, false, false);
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);

	/* It gets them, and within a minute of that the timer runs. */
	board.private_key = true;
	board.certificate = true;
	ticks_quietly(KEYS_CHECK_SECONDS + WIFI_SILENT - 1);
	CHECK(board.reboots <= 1);
	ticks_quietly(1);
	CHECK(board.reboots == 1);

	/* Asked once a minute, and not every second: it goes into TF-M. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(1);
	board.private_key = false;
	ticks_quietly(KEYS_CHECK_SECONDS - 1);
	CHECK(keys.present);
	ticks_quietly(1);
	CHECK(!keys.present);
	CHECK(board.reboots == 0);

	/* An image on trial: its own deadline ends that, which is not this code's business. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.trial = true;
	ticks_quietly(NO_CLOUD * 2);
	CHECK(board.reboots == 0);
	board.trial = false;
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);

	/* Taking the network away in the last second, and giving it back: a full wait. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(WIFI_SILENT - 1);
	CHECK(net_credentials_clear() == 0);
	ticks(1);
	CHECK(board.reboots == 0);
	board.network_stored = true;
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);
}

static void test_no_cloud_on_the_main_loop(void)
{
	/* The link stays up, as for a chip that hung while associated. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	wifi_result(0);
	link_comes_up();
	ticks_quietly(NO_CLOUD - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=no_cloud count=1\n", 1, STUCK_REASON_NO_CLOUD);

	/* Connected: for ever. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	wifi_result(0);
	link_comes_up();
	board.cloud_up = true;
	ticks_quietly(2 * HOURS);
	CHECK(board.reboots == 0);
}

static void test_each_update_state(void)
{
	static const struct {
		enum ota_state state;
		enum stuck_update kind;
	} states[] = {
		{ OTA_IDLE, STUCK_UPDATE_NONE },
		{ OTA_AWAITING_USER, STUCK_UPDATE_NONE },
		{ OTA_RETRY_WAIT, STUCK_UPDATE_WATCHED },
		{ OTA_REFRESHING, STUCK_UPDATE_WATCHED },
		{ OTA_STARTING, STUCK_UPDATE_WATCHED },
		{ OTA_DOWNLOADING, STUCK_UPDATE_WATCHED },
		{ OTA_COMMITTING, STUCK_UPDATE_WATCHED },
		{ OTA_REBOOTING, STUCK_UPDATE_WATCHED },
		{ OTA_VERIFYING, STUCK_UPDATE_BOUNDED },
		{ OTA_TESTING, STUCK_UPDATE_BOUNDED },
#if defined(CONFIG_APP_BT_OTA)
		{ OTA_BLUETOOTH, STUCK_UPDATE_BOUNDED },
#endif
	};

	for (size_t i = 0; i < ARRAY_SIZE(states); i++) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		board.ota = states[i].state;
		CHECK(update_kind() == states[i].kind);

		switch (states[i].kind) {
		case STUCK_UPDATE_NONE:
			ticks_quietly(WIFI_SILENT - 1);
			CHECK(board.reboots == 0);
			ticks(1);
			check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1,
				      STUCK_REASON_WIFI_SILENT);
			break;
		case STUCK_UPDATE_WATCHED:
			ticks_quietly(STALL - 1);
			CHECK(board.reboots == 0);
			board.update_progress++;
			ticks_quietly(1);
			ticks_quietly(STALL - 1);
			CHECK(board.reboots == 0);
			ticks(1);
			check_restart("[STUCK] restarting reason=update_stall count=0\n", 0,
				      STUCK_REASON_UPDATE_STALL);
			CHECK(stuck_count() == 0);
			break;
		default:
			ticks_quietly(2 * HOURS);
			CHECK(board.reboots == 0);
			break;
		}
	}
}

static void test_the_back_off_across_restarts(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks_quietly(WIFI_SILENT);
	CHECK(board.reboots == 1);
	CHECK(stored.record.count == 1);

	boot_again();
	ticks_quietly(5 * 60 - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);
	CHECK(stored.record.count == 2);

	boot_again();
	ticks_quietly(30 * 60 - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);
	CHECK(stored.record.count == 3);
	CHECK(stored.erases == 0);

	/* The stack answers now, and goes on answering: 30 minutes, and the record is gone. */
	boot_again();
	for (int second = 0; second < 30 * 60 - 20; second += 20) {
		ticks_quietly(19);
		wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
		ticks_quietly(1);
	}
	CHECK(stored.present);
	CHECK(stuck_count() == 3);
	ticks_quietly(20);
	CHECK(!stored.present);
	CHECK(stored.erases == 1);
	CHECK(stuck_count() == 0);
	CHECK(board.reboots == 0);
	ticks_quietly(WIFI_SILENT - 25);
	CHECK(stored.erases == 1);
}

static void test_storage_that_fails_never_blocks_a_restart(void)
{
	/*
	 * A record that cannot be read: a count of 0, with no back-off, whatever the read has left in
	 * the buffer. -EBADMSG is what store_read() says for a record of another size, after filling it.
	 */
	static const int failed_reads[] = { -EIO, -EBADMSG };

	for (size_t i = 0; i < ARRAY_SIZE(failed_reads); i++) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		stored.present = true;
		stored.record = (struct stuck_record){ .magic = STUCK_RECORD_MAGIC, .count = 4, .reason = 1 };
		stored.read_result = failed_reads[i];
		boot_again();
		CHECK(stuck_count() == 0);
		CHECK_TEXT(board.console, "");
		ticks(WIFI_SILENT - 1);
		CHECK(board.reboots == 0);
		ticks(1);
		CHECK(board.reboots == 1);
	}

	/* A record that does not exist. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(stuck_count() == 0);
	ticks(WIFI_SILENT);
	CHECK(board.reboots == 1);

	/* Rubbish in the record: the same. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	stored.present = true;
	stored.record = (struct stuck_record){ .magic = 0x12345678, .count = 4, .reason = 1 };
	boot_again();
	CHECK(stuck_count() == 0);
	ticks(WIFI_SILENT);
	CHECK(board.reboots == 1);

	/* A record that cannot be written: the restart happens anyway. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	stored.write_fails = true;
	ticks(WIFI_SILENT);
	CHECK(stored.writes == 1);
	CHECK(board.reboots == 1);
	CHECK(!stored.present);
}

/* These stay on a board from one firmware to the next, so that none can ever move or be shared. */
static void test_each_record_has_its_own_place_in_storage(void)
{
	static const int ids[] = { STORE_DEVICE_CONFIG, STORE_OTA_RECORD, STORE_DEVICE_ID,
				   STORE_INIT_FLAG, STORE_BT_OTA_RECORD, STORE_STUCK };

	for (size_t i = 0; i < ARRAY_SIZE(ids); i++) {
		for (size_t j = i + 1; j < ARRAY_SIZE(ids); j++) {
			CHECK(ids[i] != ids[j]);
		}
	}

	CHECK(STORE_STUCK == 6);
}

static void test_a_good_join_result_ends_the_silence_with_the_link_still_down(void)
{
	/* The stack has joined, and DHCP is slow. The chip is answering, so that is no reason. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks_quietly(WIFI_SILENT - 1);
	wifi_result(0);
	ticks_quietly(1);
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);
}

static void test_new_settings_give_the_cloud_its_full_wait(void)
{
	static const enum app_event_type events[] = { APP_EVENT_CLOUD_CHANGED, APP_EVENT_NET_JOIN };

	for (size_t i = 0; i < ARRAY_SIZE(events); i++) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		wifi_result(0);
		link_comes_up();
		ticks_quietly(NO_CLOUD - 1);
		CHECK(app_event_post_simple(events[i]) == 0);
		run_loop();

		/* A network that is new takes the link down first, and then it comes back. */
		if (events[i] == APP_EVENT_NET_JOIN) {
			raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
			link_goes_down();
			ticks_quietly(JOIN_QUIET_MS / MSEC_PER_SEC);
			CHECK(board.connect_requests == 2);
			wifi_result(0);
			link_comes_up();
		}

		ticks_quietly(NO_CLOUD - 1);
		CHECK(board.reboots == 0);
		ticks(1);
		check_restart("[STUCK] restarting reason=no_cloud count=1\n", 1, STUCK_REASON_NO_CLOUD);
	}
}

static void test_a_restart_at_the_top_of_the_count_writes_nothing(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	stored.present = true;
	stored.record = (struct stuck_record){ .magic = STUCK_RECORD_MAGIC, .count = STUCK_COUNT_MAX,
					       .reason = STUCK_REASON_NO_CLOUD };
	boot_again();
	CHECK(stuck_count() == STUCK_COUNT_MAX);
	ticks_quietly(6 * HOURS - 1);
	CHECK(board.reboots == 0);
	CHECK(strstr(board.console, "[STUCK]") == NULL);
	ticks(1);
	CHECK(board.reboots == 1);
	CHECK(strstr(board.console, "[STUCK] restarting reason=wifi_silent count=4\n") != NULL);
	CHECK(stored.writes == 0);
	CHECK(stored.record.reason == STUCK_REASON_NO_CLOUD);
}

#if defined(CONFIG_APP_BT_OTA)
static void test_a_bluetooth_window_holds_the_restart(void)
{
	memset(&bt, 0, sizeof(bt));
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	bt.open = true;
	bt.ui = UI_BT_WINDOW;
	ticks_quietly(17 * 60);
	CHECK(board.reboots == 0);
	bt.open = false;
	ticks_quietly(WIFI_SILENT - 1);
	CHECK(board.reboots == 0);
	ticks(1);
	CHECK(board.reboots == 1);
	memset(&bt, 0, sizeof(bt));
}
#endif

/* ---- the two holes next to it ------------------------------------------------------- */

static void test_the_cloud_gets_tried_again_after_a_lost_event(void)
{
	/* NET_UP was lost: the link is up, and nothing has been asked of the cloud. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	atomic_set(&link_up, 1);
	CHECK(cloud_retry_in == -1);
	ticks(1);
	CHECK(cloud_retry_in == CONFIG_APP_CLOUD_RETRY_SECONDS - 1);
	ticks(CONFIG_APP_CLOUD_RETRY_SECONDS - 1);
	CHECK(board.cloud_connects == 0);
	ticks(1);
	CHECK(board.cloud_connects == 1);
	CHECK(cloud_retry_in == -1);

	/* While an attempt runs, nothing more is asked. */
	ticks(CONFIG_APP_CLOUD_RETRY_SECONDS * 2);
	CHECK(board.cloud_connects == 1);
	CHECK(cloud_retry_in == -1);

	/* The attempt ended, and CLOUD_DOWN never came. */
	board.cloud_connecting = false;
	ticks(CONFIG_APP_CLOUD_RETRY_SECONDS);
	CHECK(board.cloud_connects == 1);
	ticks(1);
	CHECK(board.cloud_connects == 2);

	/* With the cloud up, the link down, or no settings, nothing is armed. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(3);
	CHECK(cloud_retry_in == -1);

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	atomic_set(&link_up, 1);
	board.cloud_up = true;
	ticks(3);
	CHECK(cloud_retry_in == -1);

	boot(DEVICE_BOOT_OPERATING, false, true, false);
	atomic_set(&link_up, 1);
	ticks(3);
	CHECK(cloud_retry_in == -1);

	/* A retry that is already on its way is left alone. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	CHECK(cloud_retry_in == CLOUD_SETTLE_SECONDS);
	ticks(1);
	CHECK(cloud_retry_in == CLOUD_SETTLE_SECONDS - 1);
}

/* ---- MQTT_RECONNECT and MQTT_HOST: APP_EVENT_CLOUD_RECONNECT --------------------------- */

static void post_event(enum app_event_type type)
{
	CHECK(app_event_post_simple(type) == 0);
	run_loop();
}

/* What cloud.c reports when an attempt has come up, and when a connection or an attempt ends. */
static void cloud_attempt_comes_up(void)
{
	board.cloud_connecting = false;
	board.cloud_up = true;
	post_event(APP_EVENT_CLOUD_UP);
}

static void cloud_connection_ends(void)
{
	board.cloud_connecting = false;
	board.cloud_up = false;
	post_event(APP_EVENT_CLOUD_DOWN);
}

static void test_a_reconnect_from_the_console(void)
{
	int connects;
	int disconnects;
	int reports;

	/* What the console says of the next attempt: at most this many seconds, and then it comes. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(app_cloud_retry_in() == -1);
	link_comes_up();
	CHECK(app_cloud_retry_in() == CLOUD_SETTLE_SECONDS + 1);
	ticks(CLOUD_SETTLE_SECONDS);
	CHECK(app_cloud_retry_in() == 1);
	CHECK(board.cloud_connects == 0);
	ticks(1);
	CHECK(board.cloud_connects == 1);
	CHECK(app_cloud_retry_in() == -1);

	/* Connected: the connection is closed, and its end connects again at once, with no back-off. */
	cloud_attempt_comes_up();
	disconnects = board.cloud_disconnects;
	reports = board.shadow_reports;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_disconnects == disconnects + 1);
	CHECK(!board.cloud_up);
	CHECK(board.cloud_connects == 1);
	cloud_connection_ends();
	CHECK(board.cloud_connects == 2);
	CHECK(app_cloud_retry_in() == -1);
	CHECK(cloud_backoff == CONFIG_APP_CLOUD_RETRY_SECONDS);
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == reports + 1);
	CHECK(!cloud_reconnect_asked);

	/* The next connection to end backs off as ever. */
	cloud_connection_ends();
	CHECK(app_cloud_retry_in() == CONFIG_APP_CLOUD_RETRY_SECONDS + 1);
	CHECK(board.cloud_connects == 2);

	/* Waiting, with the back-off grown: an attempt now, and the back-off from the start. */
	cloud_connection_ends();
	cloud_connection_ends();
	CHECK(cloud_backoff == CONFIG_APP_CLOUD_RETRY_SECONDS * 8);
	CHECK(app_cloud_retry_in() == CONFIG_APP_CLOUD_RETRY_SECONDS * 4 + 1);
	connects = board.cloud_connects;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_connects == connects + 1);
	CHECK(app_cloud_retry_in() == -1);
	CHECK(cloud_backoff == CONFIG_APP_CLOUD_RETRY_SECONDS);
	CHECK(!cloud_reconnect_asked);

	/* That attempt is under way, with the settings from before. It runs to its end... */
	CHECK(board.cloud_connecting);
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_connects == connects + 1);
	CHECK(cloud_reconnect_asked);
	ticks(CONFIG_APP_CLOUD_RETRY_SECONDS);
	CHECK(board.cloud_connects == connects + 1);

	/* ...and when it comes up, it is closed at once, with nothing sent over it, and made again. */
	reports = board.shadow_reports;
	cloud_attempt_comes_up();
	CHECK(!board.cloud_up);
	CHECK(board.shadow_reports == reports);
	CHECK(board.cloud_connects == connects + 1);
	cloud_connection_ends();
	CHECK(board.cloud_connects == connects + 2);
	CHECK(!cloud_reconnect_asked);
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == reports + 1);

	/* An attempt under way that fails: the next one starts at once, not after a back-off. */
	cloud_connection_ends();
	ticks(CONFIG_APP_CLOUD_RETRY_SECONDS + 1);
	CHECK(board.cloud_connecting);
	connects = board.cloud_connects;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	cloud_connection_ends();
	CHECK(board.cloud_connects == connects + 1);
	CHECK(cloud_backoff == CONFIG_APP_CLOUD_RETRY_SECONDS);
	CHECK(app_cloud_retry_in() == -1);

	/* No network: nothing is tried, and it connects as usual once the network is back. */
	link_goes_down();
	board.cloud_connecting = false;
	cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS * 8;
	connects = board.cloud_connects;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_connects == connects);
	CHECK(cloud_backoff == CONFIG_APP_CLOUD_RETRY_SECONDS);
	CHECK(app_cloud_retry_in() == -1);
	link_comes_up();
	CHECK(app_cloud_retry_in() == CLOUD_SETTLE_SECONDS + 1);

	/* No cloud settings: nowhere to go. */
	boot(DEVICE_BOOT_OPERATING, false, true, false);
	link_comes_up();
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_connects == 0);

	/* An update that began after the console asked keeps its connection. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	ticks(CLOUD_SETTLE_SECONDS + 1);
	cloud_attempt_comes_up();
	board.ota = OTA_DOWNLOADING;
	disconnects = board.cloud_disconnects;
	connects = board.cloud_connects;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(board.cloud_up);
	CHECK(board.cloud_disconnects == disconnects);
	CHECK(board.cloud_connects == connects);
	CHECK(!cloud_reconnect_asked);
	board.ota = OTA_IDLE;

	/* A restart forgets that it was asked. */
	board.cloud_connecting = true;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(cloud_reconnect_asked);
	boot_again();
	CHECK(!cloud_reconnect_asked);
}

static void test_ticks_do_not_pile_up(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);

	/* The main loop is held up for a minute, and the timer goes on. */
	for (int i = 0; i < 60; i++) {
		on_tick_timer(&tick_timer);
	}
	CHECK(event_queue.used == 1);

	/* So everything else still fits. */
	for (unsigned int i = 1; i < event_queue.capacity; i++) {
		CHECK(app_event_post_simple(APP_EVENT_NET_DOWN) == 0);
	}
	CHECK(app_event_post_simple(APP_EVENT_NET_DOWN) != 0);

	/* It gets to it, and the next one can go in. */
	uptime_ms += MSEC_PER_SEC;
	run_loop();
	CHECK(event_queue.used == 0);
	CHECK(board.watchdog_feeds == 1);
	on_tick_timer(&tick_timer);
	CHECK(event_queue.used == 1);
	run_loop();
	CHECK(board.watchdog_feeds == 2);

	/* A queue that was full when the timer fired does not stop the ticks for good. */
	for (unsigned int i = 0; i < event_queue.capacity; i++) {
		CHECK(app_event_post_simple(APP_EVENT_NET_DOWN) == 0);
	}
	on_tick_timer(&tick_timer);
	CHECK(atomic_get(&tick_queued) == 0);
	run_loop();
	on_tick_timer(&tick_timer);
	CHECK(event_queue.used == 1);
	run_loop();
	CHECK(board.watchdog_feeds == 3);
}

static void test_a_held_up_main_loop_does_not_hold_up_the_timers(void)
{
	/* They go by uptime: the seconds count, also when there was only one tick for all of them. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	uptime_ms += (WIFI_SILENT - 1) * MSEC_PER_SEC;
	on_tick();
	CHECK(board.reboots == 0);
	uptime_ms += MSEC_PER_SEC;
	on_tick();
	CHECK(board.reboots == 1);
}

/* ---- a join in order, see join_policy.h ---------------------------------------------- */

#define QUIET       ((int)(JOIN_QUIET_MS / MSEC_PER_SEC))
#define LEAVE_LIMIT ((int)(JOIN_LEAVE_LIMIT_MS / MSEC_PER_SEC))
#define HOLD_LIMIT  ((int)(JOIN_HOLD_LIMIT_MS / MSEC_PER_SEC))

/* A board that has been on its network for a while. */
static void board_on_its_network(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	link_comes_up();
	ticks(20);
	forget_console();
	CHECK(net_is_up());
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
}

/* What the WIFI command does after its reply, with the network that it has stored. */
static void wifi_command(const char *ssid)
{
	CHECK(net_credentials_set(ssid, strlen(ssid), NET_SECURITY_WPA2_PSK, "password1", 9) == 0);
	CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
	run_loop();
}

static void disconnect_reported(int status)
{
	const struct wifi_status info = { .status = status };

	raise_event(NET_EVENT_WIFI_DISCONNECT_COMPLETE, &info);
	run_loop();
}

static void test_a_join_on_a_link_that_is_up_waits_for_the_link_to_go(void)
{
	/* Each way that the stack says so: see on_wifi_event(). */
	for (int way = 0; way < 4; way++) {
		board_on_its_network();
		wifi_command("Second");

		/* It is asked to leave, and nothing else is asked. Nobody has said anything yet. */
		CHECK(board.disconnect_requests == 1);
		CHECK(board.connect_requests == 1);
		CHECK(net_is_up());
		CHECK_TEXT(board.console, "");

		/* It takes its time. It gets asked once, also by a second WIFI. */
		ticks(3);
		wifi_command("Second");
		ticks(1);
		CHECK(board.disconnect_requests == 1);
		CHECK(board.connect_requests == 1);

		switch (way) {
		case 0:
			raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
			link_goes_down();
			break;
		case 1:
			link_goes_down();
			disconnect_reported(0);
			break;
		case 2:
			disconnect_reported(0);
			link_goes_down();
			break;
		default:
			/* It was not as far as a link that was complete, as hostap sees it. */
			wifi_result(WIFI_STATUS_CONN_FAIL);
			link_goes_down();
			forget_console();
			break;
		}

		/* 5 s from there, to the second. */
		ticks(QUIET - 1);
		CHECK(board.connect_requests == 1);
		ticks(1);
		CHECK(board.connect_requests == 2);
		CHECK_TEXT(board.joined_ssid, "Second");

		/* That was the join: no more of them, and no more leaving. */
		wifi_result(0);
		link_comes_up();
		ticks(RETRY_SECONDS * 2);
		CHECK(board.connect_requests == 2);
		CHECK(board.disconnect_requests == 1);
		CHECK(strstr(board.console, "[WIFI] connected") != NULL);
		CHECK(board.reboots == 0);
	}
}

/* The first hang: a WIFI command within a second of [WIFI] connected. */
static void test_a_join_within_a_second_of_connecting_is_held(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	link_comes_up();
	forget_console();

	/* Nothing reaches the stack in that second, not even the request to leave. */
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
	CHECK(net_is_up());
	ticks(QUIET - 1);
	CHECK(board.disconnect_requests == 0);
	CHECK(net_is_up());
	ticks(1);
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);

	/* The link goes 4 seconds later, and only then does the wait begin. */
	ticks(4);
	raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
	link_goes_down();
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Second");
}

/* The second hang: a WIFI command within a second of the disconnect of CLEAR_WIFI. */
static void test_a_join_within_a_second_of_clear_wifi_is_held(void)
{
	/* The stack reports its disconnect after the second WIFI. */
	board_on_its_network();
	CHECK(net_credentials_clear() == 0);
	CHECK(board.disconnect_requests == 1);
	CHECK(!net_has_credentials());
	ticks(1);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);
	ticks(1);
	disconnect_reported(0);
	link_goes_down();
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Second");
	CHECK(board.disconnect_requests == 1);

	/* The stack reports it first, within the second. The wait counts from the report. */
	board_on_its_network();
	CHECK(net_credentials_clear() == 0);
	disconnect_reported(0);
	link_goes_down();
	ticks(1);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	ticks(QUIET - 2);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 1);

	/* A board that was not on any network: the request itself starts the wait. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	CHECK(net_credentials_clear() == 0);
	ticks(1);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	ticks(QUIET - 2);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);

	/* Nothing stored after it: no join, whatever the stack says, and nothing more is said. */
	board_on_its_network();
	CHECK(net_credentials_clear() == 0);
	disconnect_reported(0);
	link_goes_down();
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	forget_console();
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);
	CHECK_TEXT(board.console, "");

	/* Its disconnect never reports. It does not go on waiting, and it does not join. */
	board_on_its_network();
	CHECK(net_credentials_clear() == 0);
	ticks(LEAVE_LIMIT - 1);
	CHECK(net_is_up());
	CHECK_TEXT(board.console, "");
	ticks(1);
	CHECK(!net_is_up());
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);
}

static void test_a_disconnect_that_never_reports_on_the_main_loop(void)
{
	/* The chip has hung while associated. The timers have nothing to go on until the link goes. */
	board_on_its_network();
	wifi_command("Second");
	ticks(LEAVE_LIMIT - 1);
	CHECK(net_is_up());
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);
	CHECK_TEXT(board.console, "");

	/* At the limit it takes the link as gone, says so once, and then it joins. */
	ticks(1);
	CHECK(!net_is_up());
	CHECK_TEXT(board.console, "[WIFI] disconnected\n");
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Second");
	CHECK(board.disconnect_requests == 1);

	/* From the limit on, the silence is what it always is: the hold has added the 10 s and no more. */
	ticks_quietly(WIFI_SILENT - 3);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);

	/* A report that is late is believed, and it does not say so twice. */
	board_on_its_network();
	wifi_command("Second");
	ticks(LEAVE_LIMIT);
	forget_console();
	raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
	link_goes_down();
	CHECK_TEXT(board.console, "");
	ticks(QUIET);
	CHECK(board.connect_requests == 2);

	/* hostap waits for up to 5 s inside the request. The limit counts from the asking. */
	board_on_its_network();
	board.disconnect_takes_ms = 5000;
	wifi_command("Second");
	CHECK(board.disconnect_requests == 1);
	ticks(LEAVE_LIMIT - 6);
	CHECK(net_is_up());
	ticks(1);
	CHECK(!net_is_up());
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK(board.watchdog_feeds >= 40 + LEAVE_LIMIT - 5);

	/* It answered that its wait ran out: not gone, and the limit stays what ends this. */
	board_on_its_network();
	wifi_command("Second");
	disconnect_reported(-ETIMEDOUT);
	ticks(LEAVE_LIMIT - 1);
	CHECK(net_is_up());
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(!net_is_up());
	ticks(1);
	CHECK(board.connect_requests == 2);

	/* The link went and the stack said nothing else. The link says enough for that. */
	board_on_its_network();
	wifi_command("Second");
	link_goes_down();
	forget_console();
	ticks(LEAVE_LIMIT);
	CHECK(board.connect_requests == 1);
	CHECK_TEXT(board.console, "");
	ticks(1);
	CHECK(board.connect_requests == 2);
}

static void test_a_later_request_replaces_a_held_one(void)
{
	/* WIFI three times within seconds. The first goes, as nothing is under way. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	wifi_command("First");
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "First");
	CHECK(board.disconnect_requests == 0);

	/* Asking again does not start the wait over, or it could go on for ever. */
	ticks(1);
	wifi_command("Second");
	ticks(1);
	wifi_command("Third");
	CHECK(board.disconnect_requests == 0);
	ticks(QUIET - 3);
	CHECK(board.disconnect_requests == 0);
	ticks(1);

	/* The first has told nothing yet, so it is asked to leave before the next one starts. */
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 1);
	disconnect_reported(0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 2);
	ticks(1);
	CHECK(board.connect_requests == 3);
	CHECK(board.disconnect_requests == 1);
	CHECK_TEXT(board.joined_ssid, "Third");

	/* One join came of the two. */
	ticks(RETRY_SECONDS - 1);
	CHECK(board.connect_requests == 3);
}

static void test_a_join_while_joining(void)
{
	/* Associated, with no address yet. The link is not up, and it still has to go first. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	CHECK(!net_is_up());
	wifi_command("Second");
	CHECK(board.disconnect_requests == 0);
	ticks(QUIET);
	CHECK(board.disconnect_requests == 1);
	CHECK(board.connect_requests == 1);
	disconnect_reported(0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);

	/* The stack takes 3 s to say so: the wait counts from what it says, and not from the asking. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	wifi_command("Second");
	ticks(3);
	CHECK(board.connect_requests == 1);
	disconnect_reported(0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);

	/* The stack says that its wait ran out, so it has not left. Only the limit ends this. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	wifi_command("Second");
	ticks(QUIET);
	CHECK(board.disconnect_requests == 1);
	disconnect_reported(-ETIMEDOUT);
	ticks(LEAVE_LIMIT - 1);
	CHECK(board.connect_requests == 1);
	ticks(2);
	CHECK(board.connect_requests == 2);

	/* The join that was going on gets there during the hold. It goes, in the same order. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	ticks(2);
	wifi_result(0);
	link_comes_up();
	CHECK(board.disconnect_requests == 0);
	ticks(QUIET - 1);
	CHECK(board.disconnect_requests == 0);
	ticks(1);
	CHECK(board.disconnect_requests == 1);
	CHECK(board.connect_requests == 1);
	raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
	link_goes_down();
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 1);
}

/* An address with no result on record: what the link says is enough, in both directions. */
static void test_a_link_that_only_the_l4_events_tell_of(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	link_comes_up();
	ticks(20);
	wifi_command("Second");
	CHECK(board.disconnect_requests == 1);
	CHECK(board.connect_requests == 1);

	/* Its going counts as a change, with nothing from the Wi-Fi stack. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	link_comes_up();
	ticks(20);
	link_goes_down();
	ticks(1);
	wifi_command("Second");
	CHECK(board.disconnect_requests == 0);
	CHECK(board.connect_requests == 1);
	ticks(QUIET - 2);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
}

static void test_a_wrong_password_and_a_held_join(void)
{
	/* The chip has just been at work on it, so the right password waits like anything else. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	forget_console();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n");
	uptime_ms += 200;
	wifi_command("Right");
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Right");

	/* The result ended that join, so nothing has to leave first. */
	CHECK(board.disconnect_requests == 0);

	/* That is a new attempt, so it may say it again. */
	forget_console();
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	CHECK_TEXT(board.console, "[WIFI] failed reason=wrong password\n");

	/* The stack goes on retrying by itself. Each result starts the wait over, up to its limit. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
	wifi_command("Righter");
	for (int i = 0; i < HOLD_LIMIT - 3; i += 3) {
		ticks(3);
		wifi_result(WIFI_STATUS_CONN_WRONG_PASSWORD);
		CHECK(board.connect_requests == 1);
	}
	ticks(3);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Righter");
}

/* What a join under way, with no result yet, does to a request that comes during it. */
static void test_a_join_with_no_result_yet_leaves_before_the_next_one(void)
{
	/* 6 s into the join at boot: not `remove_network all` in the middle of authentication. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(6);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 1);
	CHECK(net_wifi_answers() == 0);
	disconnect_reported(0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.joined_ssid, "Second");
	CHECK(board.disconnect_requests == 1);

	/* Sooner than that it holds first, as for any change, and then the same. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(1);
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
	ticks(QUIET - 2);
	CHECK(board.disconnect_requests == 0);
	ticks(1);
	CHECK(board.disconnect_requests == 1);

	/* Its result comes during the hold: it is over, so there is nothing to leave. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(1);
	wifi_command("Second");
	wifi_result(WIFI_STATUS_CONN_AP_NOT_FOUND);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 0);

	/* The stack never answers the disconnect either: the limit ends it. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(6);
	wifi_command("Second");
	CHECK(board.disconnect_requests == 1);
	ticks(LEAVE_LIMIT);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 1);
	CHECK_TEXT(board.joined_ssid, "Second");

	/* It answers that its wait ran out: not gone, and the limit ends it as well. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(6);
	wifi_command("Second");
	disconnect_reported(-ETIMEDOUT);
	ticks(LEAVE_LIMIT);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);

	/* A join that the stack would have given up on by now is under way no more. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	uptime_ms += JOIN_FLIGHT_MS - 1;
	wifi_command("Second");
	CHECK(board.disconnect_requests == 1);
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	uptime_ms += JOIN_FLIGHT_MS;
	wifi_command("Second");
	CHECK(board.disconnect_requests == 0);
	CHECK(board.connect_requests == 2);

	/* A request that the stack refused never got under way. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	board.connect_result = -EIO;
	wifi_command("Second");
	board.connect_result = 0;
	ticks(QUIET);
	wifi_command("Third");
	CHECK(board.disconnect_requests == 0);
	CHECK_TEXT(board.joined_ssid, "Third");

	/* net_tick()'s retry starts over a join that has told it nothing, as it always has. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	forget_console();
	ticks(RETRY_SECONDS);
	CHECK(board.connect_requests == 2);
	CHECK(board.disconnect_requests == 0);
	CHECK_TEXT(board.console, "[WIFI] failed reason=no answer\n");
	ticks(RETRY_SECONDS);
	CHECK(board.connect_requests == 3);
	CHECK(board.disconnect_requests == 0);
}

/* A retry that comes due just as the supplicant's own reconnect gets there. */
static void test_a_held_retry_does_not_take_down_a_link_that_comes_up_by_itself(void)
{
	/* Associated with no address for 28 s, and the association drops. The retry is held. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(2);
	wifi_result(0);
	ticks(RETRY_SECONDS - 2);
	wifi_result(WIFI_STATUS_CONN_FAIL);
	forget_console();
	ticks(2);
	CHECK(join_pending(&join));
	CHECK(board.connect_requests == 1);

	/* hostap gets there by itself, with its address. Nobody asked for anything. */
	wifi_result(0);
	link_comes_up();
	forget_console();
	CHECK(net_is_up());
	ticks(1);
	CHECK(!join_pending(&join));
	CHECK(board.disconnect_requests == 0);
	CHECK(board.connect_requests == 1);
	ticks(RETRY_SECONDS * 3);
	CHECK(net_is_up());
	CHECK(board.disconnect_requests == 0);
	CHECK(board.connect_requests == 1);
	CHECK_TEXT(board.console, "");

	/* It gets an association first, and its address only later: that join gets all of its time. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(2);
	wifi_result(0);
	ticks(RETRY_SECONDS - 2);
	wifi_result(WIFI_STATUS_CONN_FAIL);
	ticks(2);
	CHECK(join_pending(&join));
	wifi_result(0);
	ticks(RETRY_SECONDS - 1);
	CHECK(!join_pending(&join));
	CHECK(board.disconnect_requests == 0);
	link_comes_up();
	ticks(RETRY_SECONDS);
	CHECK(net_is_up());
	CHECK(board.disconnect_requests == 0);

	/* An address with no result on record says the same. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(RETRY_SECONDS - 2);
	wifi_result(WIFI_STATUS_CONN_FAIL);
	ticks(2);
	CHECK(join_pending(&join));
	link_comes_up();
	ticks(1);
	CHECK(!join_pending(&join));
	CHECK(board.disconnect_requests == 0);
	CHECK(net_is_up());

	/* Somebody's WIFI is no retry: that one still goes, in order. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(RETRY_SECONDS - 2);
	wifi_result(WIFI_STATUS_CONN_FAIL);
	ticks(2);
	CHECK(join_pending(&join));
	wifi_command("Second");
	wifi_result(0);
	link_comes_up();
	ticks(QUIET);
	CHECK(join_pending(&join));
	CHECK(board.disconnect_requests == 1);

	/* And nothing changes for a retry on an association that never gets an address. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(2);
	wifi_result(0);
	ticks(RETRY_SECONDS);
	CHECK(board.disconnect_requests == 1);
	disconnect_reported(0);
	ticks(QUIET);
	CHECK(board.connect_requests == 2);
}

/* What the hold before a disconnect costs wifi_silent, which only starts when the link has gone. */
static void test_a_hold_before_leaving_adds_what_the_docs_say_to_the_silence(void)
{
	/* WIFI at once after the link came up, on a chip that hangs: 5 s of hold and 10 s of leaving. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	link_comes_up();
	forget_console();
	wifi_command("Second");
	ticks(QUIET + LEAVE_LIMIT - 1);
	CHECK(net_is_up());
	CHECK(board.disconnect_requests == 1);
	ticks(1);
	CHECK(!net_is_up());
	ticks_quietly(WIFI_SILENT - 2);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);

	/* The disconnect takes all that a stalled supplicant can take: 15 s, then 5 s, then 15 s. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(20);
	wifi_result(0);
	link_comes_up();
	forget_console();
	board.disconnect_takes_ms = 35000;
	wifi_command("Second");
	ticks(QUIET);
	CHECK(board.disconnect_requests == 1);
	CHECK(net_is_up());
	ticks(1);
	CHECK(!net_is_up());
	ticks_quietly(WIFI_SILENT - 2);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);

	/* WIFI into a join with no result: the silence is already counting, and keeps on counting. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks_quietly(6);
	wifi_command("Second");
	ticks_quietly(WIFI_SILENT - 7);
	CHECK(board.reboots == 0);
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);
}

static void test_a_held_join_is_no_answer(void)
{
	/* A chip that says nothing, and somebody who asks every second: the same 120 s. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	for (int i = 0; i < WIFI_SILENT - 1; i++) {
		CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
		run_loop();
		ticks_quietly(1);
		CHECK(net_wifi_answers() == 0);
		CHECK(board.reboots == 0);
	}
	ticks(1);
	check_restart("[STUCK] restarting reason=wifi_silent count=1\n", 1, STUCK_REASON_WIFI_SILENT);

	/* A held join holds nothing else off, whenever it is asked for. */
	for (int asked_at = 0; asked_at < WIFI_SILENT; asked_at += 17) {
		boot(DEVICE_BOOT_OPERATING, false, true, true);
		ticks_quietly(asked_at);
		wifi_command("Second");
		ticks_quietly(WIFI_SILENT - asked_at - 1);
		CHECK(board.reboots == 0);
		ticks(1);
		CHECK(board.reboots == 1);
		CHECK(stored.record.reason == STUCK_REASON_WIFI_SILENT);
	}

	/* What the stack says about a disconnect takes no scan: it says nothing of a hung join. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks_quietly(WIFI_SILENT - 1);
	raise_event(NET_EVENT_WIFI_DISCONNECT_RESULT, NULL);
	disconnect_reported(0);
	CHECK(net_wifi_answers() == 0);
	ticks(1);
	CHECK(board.reboots == 1);
}

static void test_no_network_stays_quiet(void)
{
	/* Nothing stored, and nothing is asked of the stack or said on the console. */
	boot(DEVICE_BOOT_OPERATING, false, false, true);
	forget_console();
	CHECK(net_connect() == -ENOENT);
	CHECK(app_event_post_simple(APP_EVENT_NET_JOIN) == 0);
	run_loop();
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 0);
	CHECK(board.disconnect_requests == 0);
	CHECK_TEXT(board.console, "");

	/* The network goes during the hold, by CLEAR_WIFI or by anything else. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	wifi_command("First");
	ticks(1);
	wifi_command("Second");
	CHECK(net_credentials_clear() == 0);
	forget_console();
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.console, "");

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	join_is_over();
	wifi_command("First");
	ticks(1);
	wifi_command("Second");
	board.network_stored = false;
	forget_console();
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 2);
	CHECK_TEXT(board.console, "");
	CHECK(net_connect() == -ENOENT);

	/* And it is not left behind: a network that comes later joins by its own request. */
	board.network_stored = true;
	join_is_over();
	wifi_command("Third");
	CHECK(board.connect_requests == 3);

	/* Factory mode is off the network, whatever is asked. */
	boot(DEVICE_BOOT_FACTORY, true, true, false);
	ticks(RETRY_SECONDS * 2);
	CHECK(board.connect_requests == 0);
	CHECK(board.disconnect_requests == 0);
}

static void test_a_join_gets_its_time_from_the_association(void)
{
	/* Associated at the last moment: the retry waits, as it would throw that away. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(RETRY_SECONDS - 1);
	wifi_result(0);
	forget_console();
	ticks(RETRY_SECONDS - 1);
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
	CHECK_TEXT(board.console, "");

	/* No address after all that: it starts over, in order. */
	ticks(1);
	CHECK_TEXT(board.console, "[WIFI] failed reason=no answer\n");
	CHECK(board.disconnect_requests == 1);
	CHECK(board.connect_requests == 1);
	disconnect_reported(0);
	ticks(QUIET - 1);
	CHECK(board.connect_requests == 1);
	ticks(1);
	CHECK(board.connect_requests == 2);
}

static void test_a_restart_forgets_a_held_join(void)
{
	/* REBOOT during the hold. RAM is gone, and so is the chip's state: the boot join goes at once. */
	board_on_its_network();
	wifi_command("Second");
	CHECK(board.connect_requests == 1);
	ticks(1);
	boot_again();
	CHECK(board.connect_requests == 1);
	CHECK(board.disconnect_requests == 0);
}

static void test_a_join_held_at_the_supplicant(void)
{
	/* Not ready, and a WIFI comes in meanwhile: held by neither, one join when it is ready. */
	supplicant_late = true;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	supplicant_late = false;
	wifi_command("Second");
	CHECK(board.connect_requests == 0);
	ticks(3);
	CHECK(board.connect_requests == 0);
	supplicant_is_ready();
	run_loop();
	CHECK(board.connect_requests == 1);
	CHECK_TEXT(board.joined_ssid, "Second");
	ticks(RETRY_SECONDS - 1);
	CHECK(board.connect_requests == 1);
}

/* ---- the heartbeat ---------------------------------------------------------------------- */

static void test_the_heartbeat_is_the_report(void)
{
	/*
	 * Connected: one report when that happens, and one every interval. Wi-Fi is up, as it is on a
	 * board that reaches the cloud, so the timers in stuck.c have nothing to restart it for.
	 */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == 1);
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1);
	CHECK(board.shadow_reports == 1);
	ticks(1);
	CHECK(board.shadow_reports == 2);
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS * 10);
	CHECK(board.shadow_reports == 12);
	CHECK(board.reboots == 0);

	/*
	 * A change of the update's state is reported at once, but no sooner than REPORT_FLOOR_MS after
	 * the last report: this one, a second after the heartbeat, a second later. The interval counts
	 * from there.
	 */
	board.ota_changed = true;
	ticks(1);
	CHECK(board.shadow_reports == 12);
	ticks(1);
	CHECK(board.shadow_reports == 13);
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1);
	CHECK(board.shadow_reports == 13);
	ticks(1);
	CHECK(board.shadow_reports == 14);

	/* Long enough after the last one: at the next tick. */
	ticks(5);
	board.ota_changed = true;
	ticks(1);
	CHECK(board.shadow_reports == 15);

	/* Not connected: nothing goes out, and the next one goes as soon as it can. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS * 3);
	CHECK(board.shadow_reports == 0);
	board.cloud_up = true;
	ticks(1);
	CHECK(board.shadow_reports == 1);
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1);
	CHECK(board.shadow_reports == 1);
	CHECK(board.reboots == 0);
}

/* A no-op on the main loop, which is how the console and bt_ota.c reach it. */
static void nothing(void)
{
}

static void post_nothing(void)
{
	const struct app_event event = { .type = APP_EVENT_CALL, .call.function = nothing };

	CHECK(app_event_post(&event) == 0);
	run_loop();
}

static void test_a_change_is_reported_at_once_and_not_too_often(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == 1);
	ticks(10);
	CHECK(board.shadow_reports == 1);

	/* Nothing changed: nothing more, whatever the main loop is given to do. */
	post_nothing();
	post_nothing();
	CHECK(board.shadow_reports == 1);

	/* A trial begins: the report says so after the event that changed it, before any tick. */
	board.ota = OTA_TESTING;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	CHECK(strstr(board.last_report, "\"confirmed\":false") != NULL);

	/* And ends at once: held back for the floor, then sent by a tick, saying how it is now. */
	board.ota = OTA_IDLE;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	uptime_ms += REPORT_FLOOR_MS - 1;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	ticks(1);
	CHECK(board.shadow_reports == 3);
	CHECK(strstr(board.last_report, "\"confirmed\":true") != NULL);

	/* A state that flaps every 100 ms for a minute gets one report in 2 s, and the heartbeat. */
	{
		int reports = board.shadow_reports;

		for (int step = 1; step <= 600; step++) {
			uptime_ms += 100;
			board.ota = (step % 2) != 0 ? OTA_TESTING : OTA_IDLE;
			post_nothing();
			if (step % 10 == 0) {
				uptime_ms -= MSEC_PER_SEC;
				ticks(1);
			}
		}

		CHECK(board.shadow_reports - reports <= 60 / 2 + 2);
		CHECK(board.shadow_reports - reports >= 60 / 2 - 2);
	}

	/* What it last said is what it is: the last change goes out once the floor has passed. */
	board.ota = OTA_IDLE;
	ticks(3);
	CHECK(strstr(board.last_report, "\"confirmed\":true") != NULL);

	/* Offline, a change waits for the connection, whose first report says it. */
	cloud_connection_ends();
	{
		int reports = board.shadow_reports;

		board.ota = OTA_TESTING;
		post_nothing();
		ticks(5);
		CHECK(board.shadow_reports == reports);
		cloud_attempt_comes_up();
		CHECK(board.shadow_reports == reports + 1);
		CHECK(strstr(board.last_report, "\"confirmed\":false") != NULL);
		ticks(5);
		CHECK(board.shadow_reports == reports + 1);
		board.ota = OTA_IDLE;
		ticks(1);
		CHECK(board.shadow_reports == reports + 2);
	}

	/*
	 * Wi-Fi going away is said, while the connection is still there to say it, and coming back too,
	 * which the main loop learns of from the stack.
	 */
	{
		int reports = board.shadow_reports;

		ticks(5);
		atomic_set(&link_up, 0);
		post_nothing();
		CHECK(board.shadow_reports == reports + 1);
		ticks(5);
		atomic_set(&link_up, 1);
		post_nothing();
		CHECK(board.shadow_reports == reports + 2);
	}

	/* Being stuck: the count that comes back to 0 after a long healthy run is said at once. */
	{
		int reports;

		boot(DEVICE_BOOT_OPERATING, false, true, true);
		ticks_quietly(WIFI_SILENT);
		CHECK(board.reboots == 1);
		boot_again();
		link_comes_up();
		cloud_attempt_comes_up();
		CHECK(strstr(board.last_report, "\"stuck\":{\"count\":1,") != NULL);
		for (int second = 0; second <= STUCK_HEALTHY_SECONDS && stuck_count() != 0; second++) {
			ticks_quietly(1);
		}
		CHECK(stuck_count() == 0);

		/* Within the floor, and not at the next heartbeat, which can be half a minute away. */
		reports = board.shadow_reports;
		ticks_quietly(REPORT_FLOOR_MS / MSEC_PER_SEC);
		CHECK(strstr(board.last_report, "\"stuck\":{\"count\":0,\"reason\":\"none\"}") != NULL);
		CHECK(board.shadow_reports - reports <= 1);
	}
}

/* ---- the light heartbeat, from 1.20.4 ------------------------------------------------------ */

#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
#define BEAT             CONFIG_APP_BEAT_INTERVAL_SECONDS
/* Between two full reports: at every pace that is not the full report's own second. */
#define BEATS_PER_REPORT ((CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1) / BEAT)

/* The last light heartbeat is the uptime and nothing else, as it goes under state.reported. */
static bool beat_says(int64_t seconds)
{
	char expected[sizeof(board.last_beat)];

	snprintf(expected, sizeof(expected), "{\"uptime\":%lld}", (long long)seconds);
	if (strcmp(board.last_beat, expected) != 0) {
		printf("     light heartbeat: %s, and not %s\n", board.last_beat, expected);
		return false;
	}
	return true;
}

/*
 * The last full report says the pace as a member of its own, and then the uptime, which is its last
 * member but for a Pi build's card.
 */
static bool report_says_the_pace_and(int64_t seconds)
{
	char expected[64];
	const char *at;

	snprintf(expected, sizeof(expected), "}," SAYS_BEAT "\"uptime\":%lld", (long long)seconds);
	at = strstr(board.last_report, expected);
	if (at == NULL || (strcmp(at + strlen(expected), "}") != 0 &&
			   strncmp(at + strlen(expected), ",\"pi\":", 6) != 0)) {
		printf("     full report: %s\n", board.last_report);
		return false;
	}
	return true;
}

/* A board that has been on the cloud since 7 s of uptime, where its first full report went. */
static void board_on_the_cloud(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	ticks(7);
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == 1 && board.beats == 0);
}

/*
 * At the pace of this build, whatever it is: the Makefile builds this file at 1, 5, 10, 30 and 60 s.
 * Ten minutes on the cloud, second by second. The full reports go every interval, as with no light
 * heartbeat at all, and each says the pace. A light heartbeat goes at every pace after the last
 * report, and never in a report's own second: so at 1 s there is one at every tick but a report's,
 * and at or above the full report's interval, with every tick on time, there is none at all, while
 * the report says the pace all the same.
 */
static void test_the_light_heartbeat_keeps_the_pace_of_its_build(void)
{
	int64_t connected_at;
	int beats = 0;

	board_on_the_cloud();
	connected_at = uptime_ms / MSEC_PER_SEC;
	CHECK(report_says_the_pace_and(connected_at));

	for (int second = 1; second <= CONFIG_APP_SHADOW_INTERVAL_SECONDS * 20; second++) {
		int since_report = second % CONFIG_APP_SHADOW_INTERVAL_SECONDS;

		ticks(1);
		CHECK(board.shadow_reports == 1 + second / CONFIG_APP_SHADOW_INTERVAL_SECONDS);
		if (since_report == 0) {
			CHECK(report_says_the_pace_and(connected_at + second));
		} else if (since_report % BEAT == 0) {
			beats++;
			CHECK(beat_says(connected_at + second));
		}
		CHECK(board.beats == beats);
	}

	CHECK(beats == 20 * BEATS_PER_REPORT);
	CHECK(board.longest_quiet_ms ==
	      MIN(BEAT, CONFIG_APP_SHADOW_INTERVAL_SECONDS) * MSEC_PER_SEC);
	CHECK(board.acked_reports == 0 && board.reboots == 0);
}

#if BEAT >= CONFIG_APP_SHADOW_INTERVAL_SECONDS
/*
 * At or above the full report's interval no light heartbeat is due before the report starts the
 * count again. Unless the report is late: it goes by a count of ticks, and a main loop that was held
 * up has lost some, where the heartbeat goes by the uptime. Then the heartbeat is what keeps the
 * pace, and the report follows when its ticks are counted.
 */
static void test_a_pace_not_below_the_report_s_sends_when_the_report_is_late(void)
{
	const int held_up = BEAT - CONFIG_APP_SHADOW_INTERVAL_SECONDS + 5;
	int64_t connected_at;

	board_on_the_cloud();
	connected_at = uptime_ms / MSEC_PER_SEC;
	ticks(1);
	uptime_ms += held_up * MSEC_PER_SEC;

	/* A second before the pace, by the uptime: nothing, and the report has six ticks to go. */
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 7);
	CHECK(uptime_ms / MSEC_PER_SEC == connected_at + BEAT - 1);
	CHECK(board.beats == 0 && board.shadow_reports == 1);

	/* At the pace: the uptime, alone. */
	ticks(1);
	CHECK(board.beats == 1 && board.shadow_reports == 1);
	CHECK(beat_says(connected_at + BEAT));

	/* The report goes when its ticks are counted, as late as the main loop was held up. */
	ticks(4);
	CHECK(board.beats == 1 && board.shadow_reports == 1);
	ticks(1);
	CHECK(board.beats == 1 && board.shadow_reports == 2);
	CHECK(report_says_the_pace_and(connected_at + CONFIG_APP_SHADOW_INTERVAL_SECONDS + held_up));
}
#endif

#if BEAT == 5
/* From here the tests are written for the pace a board has, 5 s: their seconds are counted out. */

static void test_the_light_heartbeat_goes_between_the_full_reports(void)
{
	int64_t connected_at;

	board_on_the_cloud();
	connected_at = uptime_ms / MSEC_PER_SEC;

	/* The full report said the pace: "beat":5, just before the uptime. */
	CHECK(report_says_the_pace_and(connected_at));

	/* Not before the pace has passed since that report: then the uptime, alone. */
	ticks(BEAT - 1);
	CHECK(board.beats == 0);
	ticks(1);
	CHECK(board.beats == 1);
	CHECK(beat_says(connected_at + BEAT));
	CHECK_TEXT(board.last_beat, "{\"uptime\":12}");
	CHECK(board.shadow_reports == 1 && board.acked_reports == 0);

	/* And again at every pace, until the second in which the full report is due. */
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - BEAT - 1);
	CHECK(board.beats == BEATS_PER_REPORT);
	CHECK(beat_says(connected_at + BEATS_PER_REPORT * BEAT));
	CHECK(board.shadow_reports == 1);

	/* That one goes when it always did, and carries the uptime itself: no heartbeat with it. */
	ticks(1);
	CHECK(board.shadow_reports == 2);
	CHECK(board.beats == BEATS_PER_REPORT);
	CHECK(report_says_the_pace_and(connected_at + CONFIG_APP_SHADOW_INTERVAL_SECONDS));

	/* The count starts again from it. */
	ticks(BEAT - 1);
	CHECK(board.beats == BEATS_PER_REPORT);
	ticks(1);
	CHECK(board.beats == BEATS_PER_REPORT + 1);
	CHECK(beat_says(connected_at + CONFIG_APP_SHADOW_INTERVAL_SECONDS + BEAT));

	/*
	 * Ten minutes of it: the full reports every interval, as with no light heartbeat at all, the
	 * heartbeats between them, and the shadow never without the uptime for longer than the pace.
	 */
	board_on_the_cloud();
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS * 20);
	CHECK(board.shadow_reports == 1 + 20);
	CHECK(board.beats == 20 * BEATS_PER_REPORT);
	CHECK(board.longest_quiet_ms == BEAT * MSEC_PER_SEC);
	CHECK(board.reboots == 0);
}

static void test_a_full_report_starts_the_light_heartbeat_s_count_again(void)
{
	int64_t now;

	/* One that a change sends at once, two seconds after a heartbeat. */
	board_on_the_cloud();
	ticks(BEAT + 2);
	CHECK(board.beats == 1);
	board.ota = OTA_TESTING;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	now = uptime_ms / MSEC_PER_SEC;

	/* Where the heartbeat would have been, three seconds on, there is none: it counts from the report. */
	ticks(BEAT - 1);
	CHECK(board.beats == 1);
	ticks(1);
	CHECK(board.beats == 2);
	CHECK(beat_says(now + BEAT));

	/* One that the console asks for (its report command). */
	ticks(2);
	app_send_reports();
	CHECK(board.shadow_reports == 3);
	now = uptime_ms / MSEC_PER_SEC;
	ticks(BEAT - 1);
	CHECK(board.beats == 2);
	ticks(1);
	CHECK(board.beats == 3);
	CHECK(beat_says(now + BEAT));

	/*
	 * A change that the tick itself finds, in the second in which a heartbeat is due: the full report
	 * goes, and no heartbeat beside it.
	 */
	board_on_the_cloud();
	ticks(BEAT - 1);
	board.ota = OTA_TESTING;
	ticks(1);
	CHECK(board.shadow_reports == 2);
	CHECK(board.beats == 0);
	ticks(BEAT);
	CHECK(board.shadow_reports == 2);
	CHECK(board.beats == 1);

	/* With changes all the time, the shadow still never waits longer than the pace for the uptime. */
	board_on_the_cloud();
	for (int second = 1; second <= 120; second++) {
		if (second % 7 == 0) {
			board.ota = board.ota == OTA_IDLE ? OTA_TESTING : OTA_IDLE;
			post_nothing();
		}
		ticks(1);
	}
	CHECK(board.beats > 0);
	CHECK(board.longest_quiet_ms == BEAT * MSEC_PER_SEC);
}

static void test_no_light_heartbeat_while_not_connected(void)
{
	/* Wi-Fi and no cloud, for longer than two full reports would take. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS * 2 + BEAT - 1);
	CHECK(board.beats == 0 && board.shadow_reports == 0);

	/*
	 * The connection is there before the main loop has been told: the tick sends the full report,
	 * as it did, and no heartbeat first, though one would be due in this very second.
	 */
	board.cloud_up = true;
	ticks(1);
	CHECK(board.shadow_reports == 1);
	CHECK(board.beats == 0);
	ticks(BEAT - 1);
	CHECK(board.beats == 0);
	ticks(1);
	CHECK(board.beats == 1);

	/* The connection ends: nothing more, however long. */
	cloud_connection_ends();
	ticks(BEAT * 5);
	CHECK(board.beats == 1);

	/* And comes back: the full report first, and the heartbeat a pace after it. */
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == 2);
	CHECK(board.beats == 1);
	ticks(BEAT - 1);
	CHECK(board.beats == 1);
	ticks(1);
	CHECK(board.beats == 2);
	CHECK(beat_says(uptime_ms / MSEC_PER_SEC));

	/* A board that was never provisioned, and one in factory mode, say nothing at all. */
	boot(DEVICE_BOOT_OPERATING, false, false, false);
	ticks(BEAT * 4);
	CHECK(board.beats == 0);
	boot(DEVICE_BOOT_FACTORY, true, true, false);
	ticks(BEAT * 4);
	CHECK(board.beats == 0);
}

static void test_a_light_heartbeat_that_fails_waits_for_the_next(void)
{
	board_on_the_cloud();
	board.beat_result = -EIO;

	/* Tried once, and not again every second: the next try is a pace later. */
	ticks(BEAT);
	CHECK(board.beats == 1);
	ticks(BEAT - 1);
	CHECK(board.beats == 1);
	ticks(1);
	CHECK(board.beats == 2);

	/* The full report knows nothing of it: it is not due for that, and goes at its own time. */
	CHECK(!report_due);
	CHECK(board.shadow_reports == 1);
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 2 * BEAT - 1);
	CHECK(board.shadow_reports == 1);
	ticks(1);
	CHECK(board.shadow_reports == 2);

	/* The next one that gets out is the next one due. */
	board.beat_result = 0;
	ticks(BEAT);
	CHECK(board.beats == BEATS_PER_REPORT + 1);
	CHECK(beat_says(uptime_ms / MSEC_PER_SEC));
}

static void test_a_full_report_that_fails_starts_the_count_again_too(void)
{
	const int tries = 4 * BEAT * MSEC_PER_SEC / REPORT_FLOOR_MS;
	int64_t out_at;

	/*
	 * A change three seconds after the connection's report, and from there no full report gets out:
	 * main.c says it again every REPORT_FLOOR_MS until one does. Each try carried the uptime, and
	 * is where the light heartbeat counts from, sent or not, as with a heartbeat that fails. So no
	 * heartbeat goes beside them, where one would be due a pace after the last report that got out.
	 */
	board_on_the_cloud();
	ticks(BEAT - 2);
	board.report_result = -EIO;
	board.ota = OTA_TESTING;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	ticks(4 * BEAT);
	CHECK(board.shadow_reports == 2 + tries);
	CHECK(board.beats == 0);
	/* Nothing with the uptime has reached the shadow since the connection's report. */
	CHECK(board.uptime_said_ms == 7 * MSEC_PER_SEC && board.longest_quiet_ms == 0);

	/* The next try gets out, and the heartbeat goes a pace after that one. */
	board.report_result = 0;
	ticks(REPORT_FLOOR_MS / MSEC_PER_SEC);
	CHECK(board.shadow_reports == 2 + tries + 1);
	CHECK(strstr(board.last_report, "\"confirmed\":false") != NULL);
	out_at = uptime_ms / MSEC_PER_SEC;
	CHECK(board.uptime_said_ms == uptime_ms);
	ticks(BEAT - 1);
	CHECK(board.beats == 0);
	ticks(1);
	CHECK(board.beats == 1);
	CHECK(beat_says(out_at + BEAT));

	/* One that fails once, at its own time, with nothing changed: the same. */
	board_on_the_cloud();
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1);
	CHECK(board.beats == BEATS_PER_REPORT);
	board.report_result = -EIO;
	ticks(1);
	CHECK(board.shadow_reports == 2);
	board.report_result = 0;
	ticks(REPORT_FLOOR_MS / MSEC_PER_SEC - 1);
	CHECK(board.shadow_reports == 2 && board.beats == BEATS_PER_REPORT);
	ticks(1);
	CHECK(board.shadow_reports == 3 && board.beats == BEATS_PER_REPORT);
	out_at = uptime_ms / MSEC_PER_SEC;
	ticks(BEAT - 1);
	CHECK(board.beats == BEATS_PER_REPORT);
	ticks(1);
	CHECK(board.beats == BEATS_PER_REPORT + 1);
	CHECK(beat_says(out_at + BEAT));
}

static void test_the_light_heartbeat_leaves_the_full_report_as_it_was(void)
{
	char said[sizeof(reported_status)];
	int64_t said_at;

	board_on_the_cloud();
	said_at = last_report_ms;
	strcpy(said, reported_status);
	CHECK(said[0] != '\0');

	/* When the last report went, what it said, whether one is due, and its count of seconds. */
	ticks(BEAT);
	CHECK(board.beats == 1);
	CHECK(last_report_ms == said_at);
	CHECK_TEXT(reported_status, said);
	CHECK(!report_due);
	CHECK(seconds_since_report == BEAT);

	/* The floor is the full report's own: a change right after a heartbeat goes at once. */
	board.ota = OTA_TESTING;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	CHECK(strstr(board.last_report, "\"confirmed\":false") != NULL);

	/* And the next change is held by that floor, as it was, for no heartbeat counts as a report. */
	board.ota = OTA_IDLE;
	post_nothing();
	CHECK(board.shadow_reports == 2);
	ticks(REPORT_FLOOR_MS / MSEC_PER_SEC);
	CHECK(board.shadow_reports == 3);
	CHECK(strstr(board.last_report, "\"confirmed\":true") != NULL);
}

static void test_the_light_heartbeat_goes_by_the_uptime(void)
{
	int64_t connected_at;

	/*
	 * A main loop that was held up for 7 s, as a slot's erase holds it: its ticks were lost but for
	 * one (test_ticks_do_not_pile_up), and that one sends the heartbeat, which is late by then.
	 */
	board_on_the_cloud();
	connected_at = uptime_ms / MSEC_PER_SEC;
	ticks(1);
	uptime_ms += 7 * MSEC_PER_SEC;
	ticks(1);
	CHECK(board.beats == 1);
	CHECK(beat_says(connected_at + 9));

	/* From there at the pace again. */
	ticks(BEAT - 1);
	CHECK(board.beats == 1);
	ticks(1);
	CHECK(board.beats == 2);

	/*
	 * A tick that the main loop gets to 300 ms late sends, and the ticks after it are on time: the
	 * fifth of them comes 4.7 s after that heartbeat, and is the one to send, not the sixth.
	 */
	ticks(BEAT - 1);
	uptime_ms += MSEC_PER_SEC + 300;
	on_tick();
	run_loop();
	CHECK(board.beats == 3);
	uptime_ms += MSEC_PER_SEC - 300;
	on_tick();
	run_loop();
	ticks(BEAT - 2);
	CHECK(board.beats == 3);
	ticks(1);
	CHECK(board.beats == 4);
	CHECK(board.longest_quiet_ms == 9 * MSEC_PER_SEC);

	/*
	 * Half a tick before the pace is the line, to the millisecond: a tick that comes 4.499 s after
	 * a heartbeat is too early for the next one, and a tick at 4.5 s sends it.
	 */
	uptime_ms += BEAT * MSEC_PER_SEC - 501;
	on_tick();
	run_loop();
	CHECK(board.beats == 4);
	uptime_ms += 1;
	on_tick();
	run_loop();
	CHECK(board.beats == 5);
	CHECK(board.shadow_reports == 1);

	/*
	 * main.c keeps the time of the last one in 32 bits of milliseconds, which start again from 0
	 * after 49.7 days of uptime: the pace holds across that, and the uptime it says is the whole one.
	 */
	board_on_the_cloud();
	uptime_ms = (int64_t)UINT32_MAX + 1 - 12 * MSEC_PER_SEC;
	ticks(1);
	CHECK(board.beats == 1);
	/* Three before the 32 bits start again, the fourth 4 s after, and two more to see it stay so. */
	for (int beat = 2; beat <= 6; beat++) {
		ticks(BEAT - 1);
		CHECK(board.beats == beat - 1);
		ticks(1);
		CHECK(board.beats == beat);
		CHECK(beat_says(uptime_ms / MSEC_PER_SEC));
	}
	CHECK(uptime_ms == (int64_t)UINT32_MAX + 1 + 14 * MSEC_PER_SEC);
	CHECK_TEXT(board.last_beat, "{\"uptime\":4294981}");
	CHECK(board.reboots == 0);
}
#endif /* BEAT == 5 */
#else
/* A build with the option at 0: the board of before 1.20.4, for which the console keeps its 90 s. */
static void test_no_light_heartbeat_with_the_option_at_0(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	link_comes_up();
	ticks(7);
	cloud_attempt_comes_up();
	CHECK(board.shadow_reports == 1);
	CHECK(strstr(board.last_report, "},\"uptime\":7}") != NULL);

	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS * 20);
	CHECK(board.beats == 0);
	CHECK(board.shadow_reports == 1 + 20);
	CHECK(strstr(board.last_report, "beat") == NULL);
	CHECK(board.longest_quiet_ms == CONFIG_APP_SHADOW_INTERVAL_SECONDS * MSEC_PER_SEC);
}
#endif

/* main.c hands the connection's comings and goings to the events, and gives them the main loop. */
static void test_the_main_loop_gives_the_events_their_turn(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(events.ups == 0 && events.downs == 0);
	ticks(3);
	CHECK(events.sends == 3);

	link_comes_up();
	cloud_attempt_comes_up();
	CHECK(events.ups == 1);
	cloud_connection_ends();
	CHECK(events.downs == 1);

	/* A connection that the console's reconnect closes at once was never one for the events. */
	cloud_attempt_comes_up();
	CHECK(events.ups == 2);
	board.cloud_connecting = true;
	board.cloud_up = false;
	post_event(APP_EVENT_CLOUD_RECONNECT);
	CHECK(cloud_reconnect_asked);
	cloud_attempt_comes_up();
	CHECK(events.ups == 2);
}

static void test_the_report_says_how_it_stands_with_being_stuck(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(strstr(board.last_report,
		     ",\"stuck\":{\"count\":0,\"reason\":\"none\"}," SAYS_BEAT "\"uptime\":") != NULL);

	/* After a restart for being stuck, at the first report. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks_quietly(WIFI_SILENT);
	CHECK(board.reboots == 1);
	boot_again();
	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(strstr(board.last_report,
		     ",\"stuck\":{\"count\":1,\"reason\":\"wifi_silent\"}," SAYS_BEAT "\"uptime\":") != NULL);
}

static void test_diagnostics_go_on_connecting_and_every_five_minutes(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.diag_reports = 0;
	board.last_diag[0] = '\0';

	/* Not connected: nothing. */
	ticks(CONFIG_APP_DIAG_INTERVAL_SECONDS * 2);
	CHECK(board.diag_reports == 0);

	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(board.diag_reports == 1);
	CHECK(strncmp(board.last_diag, "{\"diag\":{\"id\":\"fe5b26c0c5b1dcd7\",\"mac\":\"", 40) == 0);
	CHECK(strstr(board.last_diag, "\"heap\":{\"free\":") != NULL);

	ticks(CONFIG_APP_DIAG_INTERVAL_SECONDS - 1);
	CHECK(board.diag_reports == 1);
	ticks(1);
	CHECK(board.diag_reports == 2);
}

static void test_the_diagnostics_report_says_only_what_it_should(void)
{
	struct diag_values values = { .channel = 6, .heap_free = 21312, .heap_least = 9840, .heap_size = 44240 };
	char text[160];

	strcpy(values.mac, "f4:ce:36:12:34:56");
	strcpy(values.board, "nrf7002dk");
	values.layout = 1;
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strcmp(text, "{\"diag\":{\"mac\":\"f4:ce:36:12:34:56\",\"channel\":6,"
			   "\"heap\":{\"free\":21312,\"least\":9840,\"size\":44240},"
			   "\"board\":\"nrf7002dk\",\"layout\":1}}") == 0);

	/* Anything that is not an address does not go into the JSON. */
	strcpy(values.mac, "\"},\"x\":\"1");
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strstr(text, "\"mac\":\"unknown\"") != NULL);

	/* The board's own ID goes first, from 1.11.4; anything that is not one is left out. */
	strcpy(values.mac, "f4:ce:36:12:34:56");
	strcpy(values.id, "CRVIHAAN01");
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strncmp(text, "{\"diag\":{\"id\":\"CRVIHAAN01\",\"mac\":\"f4:ce:36:12:34:56\",", 52) == 0);
	strcpy(values.id, "bad\"id");
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strstr(text, "\"id\"") == NULL);

	/* The board type, from 1.13.0: only what one looks like, or "unknown". */
	static const char *const not_a_type[] = {
		"", "nRF7002DK", "nrf7002dk\"}", "nrf-7002", "nrf7002 nrf5340",
	};

	for (size_t i = 0; i < ARRAY_SIZE(not_a_type); i++) {
		strcpy(values.board, not_a_type[i]);
		CHECK(diag_format(&values, text, sizeof(text)) > 0);
		CHECK(strstr(text, ",\"board\":\"unknown\",\"layout\":1}}") != NULL);
	}
	/* With no end inside it: nothing past the field is read. */
	memset(values.board, 'z', sizeof(values.board));
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strstr(text, ",\"board\":\"unknown\",\"layout\":1}}") != NULL);
	strcpy(values.board, "nrf9999dk");
	values.layout = 2;
	CHECK(diag_format(&values, text, sizeof(text)) > 0);
	CHECK(strstr(text, ",\"board\":\"nrf9999dk\",\"layout\":2}}") != NULL);

	/* The longest one fits the buffer main.c gives it, and a short buffer is refused. */
	char longest[DIAG_REPORT_MAX + 32];

	memset(values.id, 'Z', 32);
	values.id[32] = '\0';
	strcpy(values.mac, "ff:ff:ff:ff:ff:ff");
	values.channel = 4294967295U;
	values.heap_free = values.heap_least = values.heap_size = 4294967295U;
	memset(values.board, 'z', DIAG_BOARD_MAX);
	values.board[DIAG_BOARD_MAX] = '\0';
	values.layout = 4294967295U;
	CHECK(diag_format(&values, longest, DIAG_REPORT_MAX) > 0);
	CHECK(strstr(longest, "\"board\":\"zzzzzzzzzzzzzzzz\",\"layout\":4294967295}}") != NULL);
	CHECK(diag_format(&values, longest, 40) == -ENOSPC);

	/* As it goes into the shadow, with what main.c's buffer gives the rest. */
	CHECK(sizeof("{\"state\":{\"reported\":}}") - 1 + strlen(longest) < 512);
}

static void test_the_diagnostics_report_says_the_board_type(void)
{
	struct diag_values values;

	diag_collect(&values);
	CHECK(strcmp(values.board, CONFIG_APP_BOARD_TYPE) == 0);
	CHECK(strcmp(values.board, "nrf7002dk") == 0);
	CHECK(values.layout == CONFIG_APP_IMAGE_LAYOUT && values.layout == 1);

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(board.diag_reports == 1);
	CHECK(strstr(board.last_diag, "},\"board\":\"nrf7002dk\",\"layout\":1}}") != NULL);
}

/* The console's report command (command.c) calls this: the heartbeat and the diagnostics, now. */
static void test_reports_on_request(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(board.shadow_reports == 1 && board.diag_reports == 1);

	ticks(3);
	CHECK(board.shadow_reports == 1 && board.diag_reports == 1);
	app_send_reports();
	CHECK(board.shadow_reports == 2 && board.diag_reports == 2);
	CHECK(strncmp(board.last_diag, "{\"diag\":", 8) == 0);
	CHECK(strstr(board.last_report, "\"uptime\":") != NULL);

	/* Each starts its own interval again. */
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS - 1);
	CHECK(board.shadow_reports == 2);
	ticks(1);
	CHECK(board.shadow_reports == 3);

	/* Offline: nothing. */
	board.cloud_up = false;
	app_send_reports();
	CHECK(board.shadow_reports == 3 && board.diag_reports == 2);
}

static void test_the_main_loop_gives_the_location_its_turn(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	CHECK(location.inits == 1);
	ticks(4);
	CHECK(location.ticks == 4);

	link_comes_up();
	cloud_attempt_comes_up();
	CHECK(location.downs == 0);
	cloud_connection_ends();
	CHECK(location.downs == 1);

	/* In factory mode as well: it holds itself, offline. */
	boot(DEVICE_BOOT_OPERATING, true, false, false);
	ticks(2);
	CHECK(location.ticks == 2);
}

static void test_a_new_device_id_goes_to_the_console_at_once(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	CHECK(app_event_post_simple(APP_EVENT_CLOUD_UP) == 0);
	run_loop();
	CHECK(board.diag_reports == 1);
	CHECK(strstr(board.last_diag, "\"id\":\"fe5b26c0c5b1dcd7\"") != NULL);

	/* Nothing new: no report until the interval. */
	ticks(5);
	CHECK(board.diag_reports == 1);

	/* SET_ID: the next tick tells the console. */
	strcpy(fake_device_id, "CRVIHAAN01");
	ticks(1);
	CHECK(board.diag_reports == 2);
	CHECK(strstr(board.last_diag, "\"id\":\"CRVIHAAN01\"") != NULL);
	ticks(5);
	CHECK(board.diag_reports == 2);
	strcpy(fake_device_id, "fe5b26c0c5b1dcd7");
}


static void test_the_longest_report_fits(void)
{
	/* What main.c and cloud.c hold it in: every field at its longest, by hand, with room left. */
	static const char longest[] =
		"{\"state\":{\"reported\":{\"fw\":{\"version\":\"255.255.65535+4294967295\",\"confirmed\":false},"
		"\"ota\":{\"state\":\"awaiting_user\",\"job\":\""
		"1234567890123456789012345678901234567890123456789012345678901234"
		"\",\"progress\":100,\"last\":\"rolled_back\",\"error\":\"12345678901234567890123\"},"
		"\"wifi\":{\"rssi\":-127},\"stuck\":{\"count\":4,\"reason\":\"update_stall\"},"
		/* The pace at the top of its range (firmware/app/Kconfig). */
		"\"beat\":60,"
		"\"uptime\":9223372036854775}}}";

	CHECK(sizeof(longest) < REPORT_BASE);
	CHECK(sizeof(longest) < 512);
	/* It goes out with its topic and the MQTT header, in CONFIG_MQTT_HELPER_RX_TX_BUFFER_SIZE. */
	CHECK(sizeof(longest) + 64 < 512);
#if defined(CONFIG_APP_PI_DELTA)
	/*
	 * A Pi build's, with its card at its longest after the uptime (pi_delta.h), in what cloud.h says
	 * the shadow document holds. The library sends that from the document, not from its buffer.
	 */
	CHECK(sizeof(longest) - sizeof("{\"state\":{\"reported\":}}") + 1 + sizeof(",\"pi\":") - 1 +
		      PI_DELTA_REPORT_MAX - 1 <= CLOUD_REPORTED_MAX);
	CHECK(REPORT_MAX <= CLOUD_REPORTED_MAX);
#endif
}

#if defined(CONFIG_APP_PI_DELTA)
/* pi_delta_ota.c's report of the SD card, which a Pi build's heartbeat carries. */
static struct {
	const char *json;
	/* Below 0: what it returns, having written over the whole of its buffer first. */
	int result;
	size_t len;
	int calls;
} pi_card;

int pi_delta_ota_report(char *buf, size_t len)
{
	pi_card.calls++;
	pi_card.len = len;
	if (pi_card.result < 0) {
		memset(buf, 'x', len - 1);
		buf[len - 1] = '\0';
		return pi_card.result;
	}
	return snprintf(buf, len, "%s", pi_card.json);
}

#define PI_READY                                                                                   \
	"{\"card\":\"ready\",\"version\":\"2026.11.24-1\",\"generation\":3,\"step\":\"idle\","        \
	"\"done\":0,\"total\":0}"

/* The last heartbeat is JSON, its uptime a number, and it ends with "pi":<pi> or, with pi NULL, without it. */
static bool heartbeat_with(const char *pi)
{
	cJSON *report = cJSON_Parse(board.last_report);
	const char *at = strstr(board.last_report, ",\"pi\":");
	const char *uptime = strstr(board.last_report, ",\"uptime\":");
	const cJSON *beat = cJSON_GetObjectItem(report, "beat");
	bool ok = cJSON_IsObject(report) && cJSON_IsNumber(cJSON_GetObjectItem(report, "uptime")) &&
		  cJSON_IsObject(cJSON_GetObjectItem(report, "fw")) && uptime != NULL &&
		  /* The light heartbeat's pace, a member of the report itself, or none in a build with none. */
		  (CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
			   ? cJSON_IsNumber(beat) && beat->valueint == CONFIG_APP_BEAT_INTERVAL_SECONDS
			   : beat == NULL);

	if (ok && pi == NULL) {
		ok = at == NULL && !cJSON_HasObjectItem(report, "pi") &&
		     strspn(uptime + 10, "0123456789") == strlen(uptime + 10) - 1 &&
		     board.last_report[strlen(board.last_report) - 1] == '}';
	} else if (ok) {
		/* Straight after the uptime, and the report's last key. */
		ok = at != NULL && strspn(uptime + 10, "0123456789") == (size_t)(at - uptime - 10) &&
		     strncmp(at + 6, pi, strlen(pi)) == 0 && strcmp(at + 6 + strlen(pi), "}") == 0 &&
		     cJSON_IsObject(cJSON_GetObjectItem(report, "pi"));
	}
	if (!ok) {
		printf("     heartbeat: %s\n", board.last_report);
	}
	cJSON_Delete(report);
	return ok;
}

static void test_a_pi_build_s_heartbeat_carries_its_card(void)
{
	/* Every field at its longest: what main.c leaves room for. */
	static const char longest[] =
		"{\"card\":\"updating\",\"version\":\"9999999999999999999999999999999\","
		"\"generation\":4294967295,\"step\":\"manifest\",\"done\":4294967295,\"total\":4294967295,"
		"\"os\":{\"version\":\"8888888888888888888888888888888\",\"slot\":\"a\",\"last\":\"rolled_back\","
		"\"file\":\"downloading\",\"result\":\"rolled_back\",\"done\":4294967295,\"size\":4294967295}}";
	int reports;

	memset(&pi_card, 0, sizeof(pi_card));
	pi_card.json = PI_READY;
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;

	/* In the report that carries the uptime, after it: the console takes it only from that one. */
	app_send_reports();
	CHECK(pi_card.calls == 1 && pi_card.len == PI_DELTA_REPORT_MAX);
	CHECK(heartbeat_with(PI_READY));
	CHECK(strstr(board.last_diag, "\"pi\"") == NULL);

	/* Every heartbeat. */
	reports = board.shadow_reports;
	ticks(CONFIG_APP_SHADOW_INTERVAL_SECONDS);
	CHECK(board.shadow_reports == reports + 1 && pi_card.calls == 2);
	CHECK(heartbeat_with(PI_READY));
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
	/* The light heartbeats between the two are the uptime alone: the card was not asked for them. */
	CHECK(board.beats == BEATS_PER_REPORT);
	CHECK(strncmp(board.last_beat, "{\"uptime\":", 10) == 0 && strchr(board.last_beat, ',') == NULL);
#endif

	/* A card at its longest. */
	CHECK(sizeof(longest) == PI_DELTA_REPORT_MAX);
	pi_card.json = longest;
	app_send_reports();
	CHECK(heartbeat_with(longest));

	/* One that cannot be read now (busy, or too long): the heartbeat goes all the same, without it. */
	reports = board.shadow_reports;
	pi_card.result = -EBUSY;
	app_send_reports();
	CHECK(board.shadow_reports == reports + 1);
	CHECK(heartbeat_with(NULL));
	pi_card.result = -ENOSPC;
	app_send_reports();
	CHECK(board.shadow_reports == reports + 2);
	CHECK(heartbeat_with(NULL));

	/* The last word before a restart has it too. */
	pi_card.result = 0;
	pi_card.json = PI_READY;
	app_restart(MFLT_REBOOT_UPDATE);
	CHECK(board.acked_reports == 1);
	CHECK(strstr(board.last_report, "\"ota\":{\"state\":\"rebooting\"") != NULL);
	CHECK(heartbeat_with(PI_READY));

	/* Offline: nothing is asked of the card. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = false;
	pi_card.calls = 0;
	app_send_reports();
	CHECK(pi_card.calls == 0 && board.shadow_reports == 0);
}
#endif

#if defined(CONFIG_APP_TEST_FAULT_WIFI_DEAD)
static void test_the_main_loop_gives_the_fault_its_ticks(void)
{
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	ticks(7);
	CHECK(board.fault_ticks == 7);
}
#endif

/*
 * From 1.14.0, the restart after Button 1 on an image that came over Bluetooth (bt_ota.c): the lines
 * that wait go first, then the report, which says `rebooting` and waits for AWS IoT, and only then the
 * connection goes and the board restarts.
 */
static void test_a_restart_lets_the_console_have_its_last_word(void)
{
	int reports;

	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	reports = board.shadow_reports;

	app_restart(MFLT_REBOOT_UPDATE);
	CHECK(events.flushes == 1);
	CHECK(events.reports_at_flush == reports);
	CHECK(board.acked_reports == 1);
	CHECK(board.flushes_at_ack == 1);
	CHECK(board.ack_wait_ms == 2000);
	CHECK(strstr(board.last_report, "\"ota\":{\"state\":\"rebooting\"") != NULL);
	CHECK(strstr(board.last_report, "\"fw\":{\"version\":") != NULL);
	CHECK(board.reboots_at_ack == 0);
	CHECK(board.disconnects_at_ack == 0);
	CHECK(board.cloud_disconnects == 1);
	CHECK(board.reboots == 1);
	CHECK(board.panics_at_reboot == 1);

	/* AWS IoT says nothing within the 2 s: the board restarts all the same. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	board.ack_result = -ETIMEDOUT;
	app_restart(MFLT_REBOOT_UPDATE);
	CHECK(board.acked_reports == 1);
	CHECK(board.reboots == 1);

	/* Offline: nothing to wait for. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = false;
	app_restart(MFLT_REBOOT_UPDATE);
	CHECK(events.flushes == 0);
	CHECK(board.acked_reports == 0);
	CHECK(board.reboots == 1);

	/* The heartbeat itself still goes as it did, and waits for nothing. */
	boot(DEVICE_BOOT_OPERATING, false, true, true);
	board.cloud_up = true;
	app_send_reports();
	CHECK(board.acked_reports == 0);
	CHECK(board.shadow_reports == 1);
}

int main(void)
{
	test_only_ipv4_counts_as_up();
	test_a_restart_lets_the_console_have_its_last_word();
	test_a_failed_join_is_reported_once_per_attempt();
	test_silence_from_the_stack_is_a_failure_too();
	test_clearing_the_network_disconnects();
	test_factory_mode_stays_off_the_network();
	test_the_board_joins_at_boot_whenever_a_network_is_stored();
	test_button_2();
#if defined(CONFIG_APP_BT_OTA)
	test_a_button_goes_to_bluetooth_first();
#if defined(CONFIG_APP_BT_STATIC_PASSKEY)
	test_every_boot_reads_the_board_s_own_passkey();
#endif
	test_what_the_tick_and_led1_do_for_bluetooth();
	test_the_wifi_stack_answers_or_it_does_not();
	test_associated_is_what_the_wifi_stack_says_now();
	test_a_bluetooth_window_holds_the_restart();
#endif
	test_the_incident_on_the_main_loop();
	test_a_missing_hotspot_never_restarts_the_board();
	test_a_request_the_stack_refuses_is_silence();
	test_a_chip_that_does_not_come_up_leaves_the_main_loop_running();
	test_a_supplicant_that_never_gets_ready_leaves_the_main_loop_running();
	test_a_healthy_chip_joins_when_the_supplicant_is_ready();
	test_what_stands_in_the_way_of_a_restart();
	test_no_cloud_on_the_main_loop();
	test_each_update_state();
	test_the_back_off_across_restarts();
	test_storage_that_fails_never_blocks_a_restart();
	test_each_record_has_its_own_place_in_storage();
	test_a_good_join_result_ends_the_silence_with_the_link_still_down();
	test_new_settings_give_the_cloud_its_full_wait();
	test_a_restart_at_the_top_of_the_count_writes_nothing();
	test_the_cloud_gets_tried_again_after_a_lost_event();
	test_a_reconnect_from_the_console();
	test_ticks_do_not_pile_up();
	test_a_held_up_main_loop_does_not_hold_up_the_timers();
	test_a_join_on_a_link_that_is_up_waits_for_the_link_to_go();
	test_a_join_within_a_second_of_connecting_is_held();
	test_a_join_within_a_second_of_clear_wifi_is_held();
	test_a_disconnect_that_never_reports_on_the_main_loop();
	test_a_later_request_replaces_a_held_one();
	test_a_join_while_joining();
	test_a_link_that_only_the_l4_events_tell_of();
	test_a_wrong_password_and_a_held_join();
	test_a_join_with_no_result_yet_leaves_before_the_next_one();
	test_a_held_retry_does_not_take_down_a_link_that_comes_up_by_itself();
	test_a_hold_before_leaving_adds_what_the_docs_say_to_the_silence();
	test_a_held_join_is_no_answer();
	test_no_network_stays_quiet();
	test_a_join_gets_its_time_from_the_association();
	test_a_restart_forgets_a_held_join();
	test_a_join_held_at_the_supplicant();
	test_the_heartbeat_is_the_report();
	test_a_change_is_reported_at_once_and_not_too_often();
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
	test_the_light_heartbeat_keeps_the_pace_of_its_build();
#if CONFIG_APP_BEAT_INTERVAL_SECONDS >= CONFIG_APP_SHADOW_INTERVAL_SECONDS
	test_a_pace_not_below_the_report_s_sends_when_the_report_is_late();
#endif
#if CONFIG_APP_BEAT_INTERVAL_SECONDS == 5
	test_the_light_heartbeat_goes_between_the_full_reports();
	test_a_full_report_starts_the_light_heartbeat_s_count_again();
	test_no_light_heartbeat_while_not_connected();
	test_a_light_heartbeat_that_fails_waits_for_the_next();
	test_a_full_report_that_fails_starts_the_count_again_too();
	test_the_light_heartbeat_leaves_the_full_report_as_it_was();
	test_the_light_heartbeat_goes_by_the_uptime();
#endif
#else
	test_no_light_heartbeat_with_the_option_at_0();
#endif
	test_the_main_loop_gives_the_events_their_turn();
	test_the_report_says_how_it_stands_with_being_stuck();
	test_the_longest_report_fits();
#if defined(CONFIG_APP_PI_DELTA)
	test_a_pi_build_s_heartbeat_carries_its_card();
#endif
	test_diagnostics_go_on_connecting_and_every_five_minutes();
	test_the_diagnostics_report_says_only_what_it_should();
	test_the_diagnostics_report_says_the_board_type();
	test_reports_on_request();
	test_the_main_loop_gives_the_location_its_turn();
	test_a_new_device_id_goes_to_the_console_at_once();
#if defined(CONFIG_APP_TEST_FAULT_WIFI_DEAD)
	test_the_main_loop_gives_the_fault_its_ticks();
#endif

	printf("%d application checks, %d failed\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
