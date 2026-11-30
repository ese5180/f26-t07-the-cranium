/*
 * Cranium firmware, application core: the security domain of the product.
 *
 * This is the non-secure application that runs on top of Trusted Firmware-M. It joins
 * Wi-Fi, keeps an authenticated connection to AWS IoT, reports the device's state and
 * installs firmware updates. Everything is driven by one event loop.
 */

#include <errno.h>
#include <string.h>

#include <cJSON_os.h>
#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/logging/log_ctrl.h>
#include <zephyr/sys/atomic.h>
#include <zephyr/sys/reboot.h>

#include "app_events.h"
#if defined(CONFIG_APP_BT_OTA)
#include "bt_ota.h"
#if defined(CONFIG_APP_BT_OFFLINE)
#include "bt_offline.h"
#endif
#endif
#if defined(CONFIG_APP_BT_STATIC_PASSKEY)
#include "bt_passkey.h"
#endif
#include "cloud.h"
#include "cloud_events.h"
#include "console.h"
#include "device.h"
#include "diag.h"
#if defined(CONFIG_APP_TEST_FAULT_WIFI_DEAD)
#include "fault_wifi.h"
#endif
#if defined(CONFIG_APP_BOOT_DIARY)
#include "boot_diary.h"
#endif
#include "identity.h"
#include "factory.h"
#include "health.h"
#include "location.h"
#include "mflt.h"
#include "net.h"
#include "ota.h"
#include "ota_job.h"
#if defined(CONFIG_APP_PI_LINK)
#include "pi_link.h"
#endif
#if defined(CONFIG_APP_PI_DELTA)
#include "pi_delta_ota.h"
#endif
#include "stuck.h"
#include "ui.h"
#include "version.h"

#if defined(CONFIG_APP_TEST_FAULT_WRECK_SLOTS)
#include <zephyr/storage/flash_map.h>
#include <zephyr/sys/util.h>
#endif

#if defined(CONFIG_APP_TEST_FAULT_GOLDEN_FLIP)
#include <zephyr/device.h>
#include <zephyr/devicetree.h>
#include <zephyr/drivers/flash.h>
#endif

LOG_MODULE_REGISTER(app, CONFIG_APP_LOG_LEVEL);

#define CLOUD_SETTLE_SECONDS    3
#define CLOUD_BACKOFF_MAX       300
/* A change goes to the shadow at once, but never sooner than this after the last report. */
#define REPORT_FLOOR_MS         2000
/* The most that app_restart() waits for AWS IoT to take the last report. */
#define RESTART_ACK_MS          2000
/* The heartbeat with every field at its longest fits, with room (test_app.c, the longest report). */
#define REPORT_BASE             400
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
/* The pace of the light heartbeat, as every full report says it: the console goes by it. */
#define REPORT_BEAT             "\"beat\":" STRINGIFY(CONFIG_APP_BEAT_INTERVAL_SECONDS) ","
/* Kconfig hands the number on as typed: 05 or +5 would be no JSON, and 010 is 8 to the compiler. */
BUILD_ASSERT(sizeof(STRINGIFY(CONFIG_APP_BEAT_INTERVAL_SECONDS)) - 1 ==
		     (CONFIG_APP_BEAT_INTERVAL_SECONDS < 10 ? 1 : 2),
	     "CONFIG_APP_BEAT_INTERVAL_SECONDS must be written without a sign or a leading zero");
/* In ms, half a tick before the pace: the tick nearest to it sends, and not the one after. */
#define BEAT_DUE_MS             (CONFIG_APP_BEAT_INTERVAL_SECONDS * 1000U - 500U)
#else
#define REPORT_BEAT             ""
#endif
#if defined(CONFIG_APP_PI_DELTA)
/* A Pi build's card goes after the uptime: ,"pi":{...}, at most PI_DELTA_REPORT_MAX with its zero. */
#define REPORT_PI_KEY           ",\"pi\":"
#define REPORT_MAX              (REPORT_BASE + sizeof(REPORT_PI_KEY) - 1 + PI_DELTA_REPORT_MAX - 1)
#else
#define REPORT_MAX              REPORT_BASE
#endif
BUILD_ASSERT(REPORT_MAX <= CLOUD_REPORTED_MAX, "the longest heartbeat must fit the shadow document");

K_MSGQ_DEFINE(event_queue, sizeof(struct app_event), 32, 4);

static int cloud_retry_in = -1;
static int cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS;
/*
 * The console asked for a new connection (APP_EVENT_CLOUD_RECONNECT), and the connection or the
 * attempt that was there then has not ended yet. The CLOUD_DOWN that ends it connects again at
 * once instead of backing off, and a CLOUD_UP of that attempt is closed first: it used the
 * settings from before.
 */
static bool cloud_reconnect_asked;
/* Since the last report to the shadow. A report that nothing asked for is the board's heartbeat. */
static int seconds_since_report;
/* When the last report was sent, and what of the board's state it said: see report_changes(). */
static int64_t last_report_ms = -REPORT_FLOOR_MS;
static char reported_status[192];
/* Something the report carries has changed, and the floor holds it back. */
static bool report_due;
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
/* When the uptime last went to the shadow, in a full report or alone: see publish_beat(). */
static uint32_t uptime_sent_ms;
#endif
static int seconds_since_diag;
/* A tick is in the queue. A main loop that is held up must not come back to a queue full of them. */
static atomic_t tick_queued;

int app_event_post(const struct app_event *event)
{
	return k_msgq_put(&event_queue, event, K_NO_WAIT);
}

int app_event_post_simple(enum app_event_type type)
{
	const struct app_event event = { .type = type };

	return app_event_post(&event);
}

/* on_tick() counts the value down once a tick, and connects on the tick that takes it below 0. */
int app_cloud_retry_in(void)
{
	return cloud_retry_in < 0 ? -1 : cloud_retry_in + 1;
}

static void on_tick_timer(struct k_timer *timer)
{
	ARG_UNUSED(timer);

	/* Other events are lost if they find the queue full. What counts time goes by uptime. */
	if (atomic_cas(&tick_queued, 0, 1) && app_event_post_simple(APP_EVENT_TICK) != 0) {
		atomic_set(&tick_queued, 0);
	}
}

K_TIMER_DEFINE(tick_timer, on_tick_timer, NULL);

static bool provisioned(void)
{
	return identity_settings_get() != NULL && net_has_credentials();
}

static void update_ui(void)
{
#if defined(CONFIG_APP_BT_OTA)
	if (bt_ota_is_open()) {
		ui_set_state(bt_ota_ui_state());
		return;
	}
#endif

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

/*
 * What the heartbeat carries, apart from the signal strength and the uptime, which change all the
 * time, and with whether the network is up: a report goes as soon as this changes.
 */
static void status_text(char *buf, size_t len)
{
	const char *job_id = ota_job_id();

	(void)snprintk(buf, len, "%s|%d|%s|%s|%d|%s|%s|%u|%s|%d", fw_version_running_string(),
		       ota_state() == OTA_TESTING, ota_state_name(), job_id != NULL ? job_id : "",
		       ota_progress(), ota_last_result(), ota_last_error(), (unsigned int)stuck_count(),
		       stuck_reason_name(), net_is_up());
}

#if defined(CONFIG_APP_PI_DELTA)
/*
 * A Pi build's SD card (pi_delta_ota_report()) in place of the report's closing brace: the console
 * takes it only from the report that carries the uptime, so that a board that goes back to a build
 * without it stops counting as one with a card. written is the report's length, below REPORT_BASE,
 * which leaves PI_DELTA_REPORT_MAX and the brace after the key. A card that cannot be read now
 * leaves the report as it was: what the card wrote is then past the report's terminating zero.
 */
static void report_add_pi(char *reported, int written)
{
	char *at = reported + written - 1 + sizeof(REPORT_PI_KEY) - 1;
	int card = pi_delta_ota_report(at, PI_DELTA_REPORT_MAX);

	if (card >= 0) {
		memcpy(reported + written - 1, REPORT_PI_KEY, sizeof(REPORT_PI_KEY) - 1);
		at[card] = '}';
		at[card + 1] = '\0';
	}
}
#endif

/*
 * Publish what the console shows for this device. Nothing here is secret. AWS IoT stamps the time
 * that it gets the uptime, which is what the console calls the last heartbeat; from 1.20.4 the light
 * heartbeat carries the uptime between these reports (publish_beat()), at the pace that this report
 * says as "beat". state is the update's state as it goes out, which app_restart() says for itself.
 * With ack_ms, wait that long at most for AWS IoT to take it.
 */
static void publish_report_as(const char *state, int32_t ack_ms)
{
	char job[OTA_JOB_ID_MAX + 3] = "null";
	char reported[REPORT_MAX];
	const char *job_id = ota_job_id();
	int written;
	int err = -ENOSPC;

	if (!cloud_is_connected()) {
		return;
	}

	/* What this report says, whether or not it gets out: a report that failed tries again. */
	last_report_ms = k_uptime_get();
	report_due = false;
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
	/* It carries the uptime: the light heartbeat counts from here. */
	uptime_sent_ms = (uint32_t)last_report_ms;
#endif

	if (job_id != NULL) {
		(void)snprintk(job, sizeof(job), "\"%s\"", job_id);
	}

	written = snprintk(reported, sizeof(reported),
			   "{\"fw\":{\"version\":\"%s\",\"confirmed\":%s},"
			   "\"ota\":{\"state\":\"%s\",\"job\":%s,\"progress\":%d,"
			   "\"last\":\"%s\",\"error\":\"%s\"},"
			   "\"wifi\":{\"rssi\":%d},\"stuck\":{\"count\":%u,\"reason\":\"%s\"},"
			   REPORT_BEAT "\"uptime\":%lld}",
			   fw_version_running_string(),
			   ota_state() == OTA_TESTING ? "false" : "true", state, job,
			   ota_progress(), ota_last_result(), ota_last_error(), net_rssi(),
			   (unsigned int)stuck_count(), stuck_reason_name(),
			   k_uptime_get() / MSEC_PER_SEC);

	if (written > 0 && written < REPORT_BASE) {
#if defined(CONFIG_APP_PI_DELTA)
		report_add_pi(reported, written);
#endif
		err = ack_ms > 0 ? cloud_shadow_report_acked(reported, ack_ms)
				 : cloud_shadow_report(reported);
	}

	if (err == 0) {
		status_text(reported_status, sizeof(reported_status));
	} else {
		reported_status[0] = '\0';
	}

	seconds_since_report = 0;
}

static void publish_report(void)
{
	publish_report_as(ota_state_name(), 0);
}

#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
/*
 * The light heartbeat, from 1.20.4: the uptime and nothing else, between the full reports, so that
 * the console can tell sooner that the board is there (CONFIG_APP_BEAT_INTERVAL_SECONDS has its
 * rule). Once a tick: it goes when the pace has passed since the uptime last went out, by the uptime
 * and not by a count of ticks, so that a main loop that was held up sends it at its next tick. A
 * full report carries the uptime and starts the wait again. So does a heartbeat that did not get
 * out, which is not tried again every second, and offline nothing is sent. The full report is not
 * touched: when it is due, and what it last said, are as they were.
 */
static void publish_beat(void)
{
	char reported[sizeof("{\"uptime\":9223372036854775}")];
	int64_t now = k_uptime_get();

	if ((uint32_t)now - uptime_sent_ms < BEAT_DUE_MS) {
		return;
	}

	uptime_sent_ms = (uint32_t)now;
	if (cloud_is_connected()) {
		(void)snprintk(reported, sizeof(reported), "{\"uptime\":%lld}",
			       (long long)(now / MSEC_PER_SEC));
		(void)cloud_shadow_report(reported);
	}
}
#endif

/*
 * The console's last word from this boot, before a restart that a person asked for at the board:
 * what is printed goes first, then the report, in the state of a board that restarts into the
 * bootloader, and AWS IoT acknowledges that report, which it can only do after it has taken the lines
 * before it on the same connection. At most RESTART_ACK_MS. Then the restart, whatever came of it.
 */
void app_restart(int why)
{
	if (cloud_is_connected()) {
		cloud_events_flush();
		publish_report_as("rebooting", RESTART_ACK_MS);
	}

	cloud_disconnect();
	mflt_reboot_mark((enum mflt_reboot)why);
	LOG_PANIC();
	sys_reboot(SYS_REBOOT_COLD);
}

/*
 * A change to what the heartbeat carries goes out at once instead of with the next heartbeat: the
 * update's state, the trial, being stuck, the network. Never sooner than REPORT_FLOOR_MS after the
 * last report, so that a state that flaps cannot flood the shadow. Offline, nothing is said: the
 * connection's first report says how it stands.
 */
static void report_changes(void)
{
	/* The main loop's alone: off its stack, which the TLS layer below a report needs. */
	static char now[sizeof(reported_status)];

	if (!cloud_is_connected()) {
		return;
	}

	status_text(now, sizeof(now));
	if (strcmp(now, reported_status) != 0) {
		report_due = true;
	}

	if (report_due && k_uptime_get() - last_report_ms >= REPORT_FLOOR_MS) {
		publish_report();
	}
}

/* The diagnostics report (src/diag.h): slow-changing things, apart from the heartbeat. */
/* The device ID the console last heard, so that a new one (SET_ID, INIT) goes out at once. */
static char reported_id[DEVICE_ID_MAX + 1];

static void publish_diag(void)
{
	struct diag_values values;
	char reported[DIAG_REPORT_MAX];

	if (!cloud_is_connected()) {
		return;
	}

	diag_collect(&values);
	if (diag_format(&values, reported, sizeof(reported)) > 0 && cloud_shadow_report(reported) == 0) {
		strncpy(reported_id, values.id, sizeof(reported_id) - 1);
	}
	seconds_since_diag = 0;
}

void app_send_reports(void)
{
	publish_report();
	publish_diag();
}

static void on_tick(void)
{
	health_feed();

	/* In factory mode the board stays off the network until INIT has been run. */
	if (!device_is_factory()) {
		net_tick();
	}

	if (net_is_up() && !cloud_is_connected() && identity_settings_get() != NULL) {
		/* The events that set this can be lost. Nobody would try again until the link drops. */
		if (cloud_retry_in < 0 && !cloud_is_connecting()) {
			cloud_retry_in = cloud_backoff;
		}

		if (cloud_retry_in >= 0 && --cloud_retry_in < 0) {
			cloud_connect();
		}
	}

	ota_on_tick();

#if defined(CONFIG_APP_TEST_FAULT_WIFI_DEAD)
	fault_wifi_on_tick();
#endif

#if defined(CONFIG_APP_BT_OTA)
	bt_ota_on_tick();
#if defined(CONFIG_APP_BT_OFFLINE)
	bt_offline_on_tick();
#endif
	update_ui();
#endif

	if (ota_take_changed()) {
		report_due = true;
		update_ui();
	}

	if (++seconds_since_report >= CONFIG_APP_SHADOW_INTERVAL_SECONDS) {
		publish_report();
	}

	if (++seconds_since_diag >= CONFIG_APP_DIAG_INTERVAL_SECONDS ||
	    (cloud_is_connected() && strcmp(device_id(), reported_id) != 0 &&
	     device_id_valid(device_id()))) {
		publish_diag();
	}

	location_on_tick();
	stuck_on_tick();
	report_changes();
#if CONFIG_APP_BEAT_INTERVAL_SECONDS > 0
	/* After whatever sends a full report in this tick: then no heartbeat is due. */
	publish_beat();
#endif
	cloud_events_send();
#if defined(CONFIG_APP_PI_PLAYS)
	/* The Pi's last np, if it has not gone yet, as a play. */
	pi_link_plays_on_tick();
#endif
	mflt_on_tick();
}

static void on_button(const struct app_event *event)
{
#if defined(CONFIG_APP_BT_OTA)
	if (bt_ota_on_button(event->button.id, event->button.long_press, event->button.physical)) {
		return;
	}
#endif

	/* Holding Button 2 erases everything that was provisioned onto the device. */
	if (event->button.id == APP_BUTTON_2 && event->button.long_press) {
		if (ota_state() != OTA_IDLE) {
			LOG_WRN("Factory reset ignored while an update is in progress");
			return;
		}

		cloud_disconnect();
		(void)factory_reset();
		mflt_reboot_mark(MFLT_REBOOT_FACTORY_RESET);
		LOG_PANIC();
		sys_reboot(SYS_REBOOT_COLD);
	}

	ota_on_button(event->button.id);
}

static void on_job_message(void)
{
	enum cloud_job_message kind;
	enum ota_job_result result;
	const struct ota_job *job;

	if (cloud_job_message_get(&kind, &result, &job)) {
		ota_on_job_message(kind, result, job);
	}

	if (cloud_job_message_done()) {
		/* Another jobs message arrived meanwhile and was dropped: ask again. */
		(void)cloud_jobs_request_next();
	}
}

/* Without waiting for a retry: a new connection if there is a network and somewhere to go. */
static void connect_cloud_now(void)
{
	cloud_retry_in = -1;

	if (!device_is_factory() && net_is_up() && identity_settings_get() != NULL) {
		cloud_connect();
	}
}

/* APP_EVENT_CLOUD_RECONNECT. See cloud_reconnect_asked for how a connection that is there ends. */
static void reconnect_cloud(void)
{
	/* The console refuses during an update. An update can have begun since it posted this. */
	if (ota_state() != OTA_IDLE) {
		LOG_WRN("Reconnect ignored while an update is in progress");
		return;
	}

	LOG_INF("Reconnecting to AWS IoT, as asked on the console");
	cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS;

	if (cloud_is_connected() || cloud_is_connecting()) {
		cloud_reconnect_asked = true;
		cloud_disconnect();
		return;
	}

	connect_cloud_now();
}

static void decide_mode(void)
{
	switch (device_boot()) {
	case DEVICE_BOOT_MIGRATED:
		console_event("CONSOLE", "migrated: device id set to %s", device_id());
		break;
	case DEVICE_BOOT_MIGRATION_FAILED:
		LOG_ERR("The device id could not be stored; will try again at the next boot");
		break;
	case DEVICE_BOOT_UNREADABLE:
		LOG_ERR("Storage could not be read; running as provisioned, nothing was written");
		break;
	default:
		break;
	}
}

static void handle(const struct app_event *event)
{
	switch (event->type) {
	case APP_EVENT_NET_UP:
		LOG_INF("Network is up");
#if defined(CONFIG_APP_BOOT_DIARY)
		boot_diary_stage(BOOT_DIARY_NET_UP);
#endif
		net_report_up();
		mflt_on_net_up();
		cloud_retry_in = CLOUD_SETTLE_SECONDS;
		break;
	case APP_EVENT_NET_DOWN:
		LOG_INF("Network is down");
		net_report_down();
		mflt_on_net_down();
		cloud_disconnect();
		cloud_retry_in = -1;
		break;
	case APP_EVENT_NET_JOIN:
		stuck_on_new_settings();
		(void)net_connect();
		break;
	case APP_EVENT_NET_JOIN_FAILED:
		net_report_join_failed(event->join_failed.reason);
		break;
	case APP_EVENT_CLOUD_UP:
		if (cloud_reconnect_asked) {
			/* Its CLOUD_DOWN connects again, with what is set now. */
			LOG_INF("Connected to AWS IoT with the settings from before: reconnecting");
			cloud_disconnect();
			break;
		}

		LOG_INF("Connected to AWS IoT");
		cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS;
		cloud_retry_in = -1;
		ota_on_cloud_up();
		publish_report();
		publish_diag();
#if defined(CONFIG_APP_BOOT_DIARY)
		boot_diary_stage(BOOT_DIARY_CLOUD_UP);
		boot_diary_report();
#endif
		/* Last: the update's messages go first on a new connection. */
		cloud_events_on_cloud_up();
		mflt_on_cloud_up();
		break;
	case APP_EVENT_CLOUD_DOWN:
		LOG_INF("Disconnected from AWS IoT");
		cloud_events_on_cloud_down();
		mflt_on_cloud_down();
		location_on_cloud_down();
		if (cloud_reconnect_asked) {
			cloud_reconnect_asked = false;
			connect_cloud_now();
		} else if (net_is_up()) {
			cloud_retry_in = cloud_backoff;
			cloud_backoff = MIN(cloud_backoff * 2, CLOUD_BACKOFF_MAX);
		}
		break;
	case APP_EVENT_CLOUD_CHANGED:
		stuck_on_new_settings();
		cloud_backoff = CONFIG_APP_CLOUD_RETRY_SECONDS;
		cloud_retry_in = CLOUD_SETTLE_SECONDS;
		break;
	case APP_EVENT_CLOUD_RECONNECT:
		reconnect_cloud();
		break;
	case APP_EVENT_JOB_MESSAGE:
		on_job_message();
		break;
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
	case APP_EVENT_TICK:
		atomic_set(&tick_queued, 0);
		on_tick();
		return;
	case APP_EVENT_CALL:
		event->call.function();
		break;
	default:
		break;
	}

	update_ui();
	report_changes();
}

#if defined(CONFIG_APP_TEST_FAULT_WRECK_SLOTS)
/* Where an MCUboot image keeps its metadata. See bootutil/image.h in MCUboot. */
#define IMAGE_HEADER_HDR_SIZE_OFFSET 8
#define IMAGE_TLV_INFO_MAGIC         0x6907
#define IMAGE_TLV_SHA256             0x10

struct image_sizes {
	uint16_t header;
	uint16_t protected_tlv;
	uint32_t image;
};

struct image_tlv_entry {
	uint8_t type;
	uint8_t unused;
	uint16_t length;
};

struct image_tlv_area {
	uint16_t magic;
	uint16_t total;
};

/* Writing zeros needs no erase: that is why anything with write access can do this. */
static void clear_word(const struct flash_area *area, off_t offset)
{
	const uint32_t zero = 0;
	int err = flash_area_write(area, offset, &zero, sizeof(zero));

	LOG_ERR("Test image: cleared the word at %ld of area %u: %d", (long)offset, area->fa_id, err);
}

/* The offset of the first whole word of the image's hash, or -1 if it cannot be found. */
static off_t find_hash(const struct flash_area *area)
{
	struct image_sizes sizes;
	struct image_tlv_area tlvs;
	struct image_tlv_entry entry;
	off_t offset;
	off_t end;

	if (flash_area_read(area, IMAGE_HEADER_HDR_SIZE_OFFSET, &sizes, sizeof(sizes)) != 0) {
		return -1;
	}

	offset = (off_t)sizes.header + sizes.image + sizes.protected_tlv;
	if (flash_area_read(area, offset, &tlvs, sizeof(tlvs)) != 0 ||
	    tlvs.magic != IMAGE_TLV_INFO_MAGIC) {
		return -1;
	}

	end = offset + tlvs.total;
	offset += sizeof(tlvs);

	while (offset < end && flash_area_read(area, offset, &entry, sizeof(entry)) == 0) {
		offset += sizeof(entry);
		if (entry.type == IMAGE_TLV_SHA256) {
			return ROUND_UP(offset, sizeof(uint32_t));
		}
		offset += entry.length;
	}

	return -1;
}

/* What a compromised application could do to the way back. It runs once: then nothing is valid. */
static void wreck_slots(void)
{
	const struct flash_area *area;
	off_t hash;

	if (flash_area_open(PARTITION_ID(slot0_partition), &area) == 0) {
		hash = find_hash(area);
		if (hash >= 0) {
			clear_word(area, hash);
		} else {
			LOG_ERR("Test image: the primary slot's hash was not found");
		}
		flash_area_close(area);
	}

	if (flash_area_open(PARTITION_ID(slot1_partition), &area) == 0) {
		clear_word(area, 0);
		flash_area_close(area);
	}
}
#endif /* CONFIG_APP_TEST_FAULT_WRECK_SLOTS */

#if defined(CONFIG_APP_TEST_FAULT_GOLDEN_FLIP)
/* golden_partition in MCUboot's overlay. This application has no area for it, on purpose. */
#define GOLDEN_FLASH_ADDRESS 0x700000

/* Clear one set bit: writing zeros needs no erase. Each boot of this image clears one more. */
static void damage_golden_copy(void)
{
	const struct device *flash = DEVICE_DT_GET(DT_NODELABEL(mx25r64));
	const off_t address = GOLDEN_FLASH_ADDRESS + CONFIG_APP_TEST_GOLDEN_FLIP_OFFSET;
	uint8_t before;
	uint8_t after;
	int err = device_is_ready(flash) ? flash_read(flash, address, &before, 1) : -ENODEV;

	if (err == 0 && before == 0) {
		LOG_ERR("Test image: the golden byte at %ld has no bit left to clear", (long)address);
		return;
	}

	if (err == 0) {
		after = before & (before - 1);
		err = flash_write(flash, address, &after, 1);
	}

	if (err != 0) {
		LOG_ERR("Test image: the golden copy could not be damaged: %d", err);
		return;
	}

	LOG_ERR("Test image: golden byte at %ld changed from %02x to %02x", (long)address, before,
		after);
}
#endif /* CONFIG_APP_TEST_FAULT_GOLDEN_FLIP */

int main(void)
{
	struct app_event event;

	LOG_INF("Cranium firmware %s", fw_version_running_string());

#if defined(CONFIG_APP_BOOT_DIARY)
	boot_diary_begin();
#endif

	cJSON_Init();

	if (health_init() != 0) {
		LOG_WRN("Running without a watchdog");
	}

	(void)ui_init();

	if (identity_init() != 0) {
		LOG_ERR("Device identity is not available");
	}

	LOG_INF("Thing name: %s", identity_thing_name());
	mflt_init();

	decide_mode();
#if defined(CONFIG_APP_BT_STATIC_PASSKEY)
	/*
	 * The board's own passkey from protected storage, before anything can open a window or ask
	 * for STATUS. Without this it read "unset" after every restart, whatever was stored (#199).
	 */
	bt_passkey_init();
#endif
	console_start();
#if defined(CONFIG_APP_PI_LINK)
	pi_link_start();
#endif
	stuck_init();

	if (ota_init() != 0) {
		LOG_ERR("Update manager could not start");
	}

#if defined(CONFIG_APP_BOOT_DIARY)
	boot_diary_stage(BOOT_DIARY_OTA_READY);
#endif

	if (net_init() != 0) {
		LOG_ERR("Networking could not start");
	}

	location_init();

	/*
	 * Whatever came of that. net_init() does not wait for the Wi-Fi stack, so this runs on a chip
	 * that did not come up as well. net_connect() tries the interface again from the tick, and
	 * the stuck timers restart the board if it stays that way.
	 */
	if (cloud_init() != 0) {
		LOG_ERR("The cloud connection could not start");
	}

	if (device_is_factory()) {
		LOG_WRN("Factory mode: send INIT|<id> on the console");
	} else if (net_has_credentials()) {
		(void)net_connect();
	}

	if (!device_is_factory() && !provisioned()) {
		LOG_WRN("This device is not provisioned yet (see tools/provision_device.py)");
	}

	update_ui();
	k_timer_start(&tick_timer, K_SECONDS(1), K_SECONDS(1));

	if (IS_ENABLED(CONFIG_APP_TEST_FAULT_CRASH)) {
		LOG_ERR("Test image: crashing on purpose");
		LOG_PANIC();
		k_oops();
	}

	if (IS_ENABLED(CONFIG_APP_TEST_FAULT_HANG)) {
		LOG_ERR("Test image: hanging on purpose, the watchdog will fire");
		while (true) {
			k_msleep(MSEC_PER_SEC);
		}
	}

#if defined(CONFIG_APP_TEST_FAULT_WRECK_SLOTS)
	LOG_ERR("Test image: damaging both image slots on purpose");
	wreck_slots();
	LOG_PANIC();
	sys_reboot(SYS_REBOOT_COLD);
#endif

#if defined(CONFIG_APP_TEST_FAULT_GOLDEN_FLIP)
	LOG_ERR("Test image: damaging the golden copy on purpose");
	damage_golden_copy();
#endif

	while (true) {
		(void)k_msgq_get(&event_queue, &event, K_FOREVER);
		handle(&event);
	}

	return 0;
}
