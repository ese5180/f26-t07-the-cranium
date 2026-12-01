/*
 * Our own hourly heartbeat (heartbeat_line.h): see own.h.
 *
 * The calls of mflt.h that a build with Memfault counts for its metrics, this counts itself, with no
 * Memfault code, and once every CONFIG_APP_OWN_HEARTBEAT_SECONDS it sends them to the board log as one
 * line with the tag "metrics": the same 17 values, in the same order and with the same meaning as the
 * SDK's heartbeat had them in 1.22.4's first version, with CPU from the kernel's run-time statistics. Each
 * heartbeat starts at zero; the times are how long, of this heartbeat, the link was up. Everything is on
 * the main loop, except the connection's own two calls, which come from the MQTT library's thread: one
 * lock covers it all.
 */

#include "mflt.h"

#include <zephyr/kernel.h>
#include <zephyr/sys/util.h>

#include "cloud_events.h"
#include "heartbeat_line.h"
#include "net.h"
#include "stuck.h"
#include "supply.h"

/* A link that is down. */
#define DOWN (-1)

static struct k_spinlock lock;
static struct {
	/* When this heartbeat started, and since when each link has been up in it, or DOWN. */
	int64_t since_ms;
	int64_t cloud_up_ms;
	int64_t wifi_up_ms;
	/* How long each was up before that, in this heartbeat. */
	uint32_t cloud_ms;
	uint32_t wifi_ms;
	uint32_t wifi_disconnects;
	uint32_t mqtt_reconnects;
	uint32_t sync_ok;
	uint32_t sync_failed;
	/* Updates that ended this hour (counted with their outcome, which may come after the update's restart). */
	uint32_t ota_attempts;
	uint32_t ota_failures;
	uint32_t ota_refusals;
	/* Connections to AWS IoT since the start: all after the first are reconnects. */
	bool connected_once;
} counts = {
	.cloud_up_ms = DOWN,
	.wifi_up_ms = DOWN,
};
static uint32_t seconds;

/* The time a link has been up since `from`, and from now on counted from now. Under the lock. */
static uint32_t up_until_now(int64_t *from, int64_t now)
{
	uint32_t ms = 0;

	if (*from != DOWN) {
		ms = (uint32_t)MIN(now - *from, (int64_t)UINT32_MAX);
		*from = now;
	}
	return ms;
}

static void set(struct heartbeat_value *value, int32_t to)
{
	value->value = to;
	value->set = true;
}

/* Take this heartbeat's values, and start the next one. */
static void take(struct heartbeat_value values[HB_METRICS])
{
	int64_t now = k_uptime_get();
	k_spinlock_key_t key = k_spin_lock(&lock);

	counts.cloud_ms += up_until_now(&counts.cloud_up_ms, now);
	counts.wifi_ms += up_until_now(&counts.wifi_up_ms, now);
	set(&values[HB_INTERVAL_MS], (int32_t)MIN(now - counts.since_ms, (int64_t)INT32_MAX));
	set(&values[HB_CLOUD_CONNECTED_MS], (int32_t)counts.cloud_ms);
	set(&values[HB_WIFI_CONNECTED_MS], (int32_t)counts.wifi_ms);
	set(&values[HB_WIFI_DISCONNECTS], (int32_t)counts.wifi_disconnects);
	set(&values[HB_MQTT_RECONNECTS], (int32_t)counts.mqtt_reconnects);
	set(&values[HB_SYNC_OK], (int32_t)counts.sync_ok);
	set(&values[HB_SYNC_FAILED], (int32_t)counts.sync_failed);
	set(&values[HB_OTA_ATTEMPTS], (int32_t)counts.ota_attempts);
	set(&values[HB_OTA_FAILURES], (int32_t)counts.ota_failures);
	set(&values[HB_OTA_REFUSALS], (int32_t)counts.ota_refusals);
	counts.since_ms = now;
	counts.cloud_ms = 0;
	counts.wifi_ms = 0;
	counts.wifi_disconnects = 0;
	counts.mqtt_reconnects = 0;
	counts.sync_ok = 0;
	counts.sync_failed = 0;
	counts.ota_attempts = 0;
	counts.ota_failures = 0;
	counts.ota_refusals = 0;
	k_spin_unlock(&lock, key);
}

#if defined(CONFIG_SCHED_THREAD_USAGE_ALL)
/*
 * The share of the CPU's cycles since the last heartbeat that went to threads other than the idle one, in
 * hundredths of a percent: the kernel counts both (THREAD_RUNTIME_STATS, SCHED_THREAD_USAGE_ALL), and only
 * the difference is taken here. Empty when the counters did not move.
 */
static void cpu_in_use(struct heartbeat_value *value)
{
	static uint64_t last_all;
	static uint64_t last_busy;
	k_thread_runtime_stats_t stats;

	if (k_thread_runtime_stats_all_get(&stats) != 0 || stats.execution_cycles <= last_all ||
	    stats.total_cycles < last_busy) {
		return;
	}
	uint64_t all = stats.execution_cycles - last_all;
	uint64_t busy = MIN(stats.total_cycles - last_busy, all);

	last_all = stats.execution_cycles;
	last_busy = stats.total_cycles;
	set(value, (int32_t)((busy * 10000U) / all));
}
#endif

static void send_heartbeat(void)
{
	struct heartbeat_value values[HB_METRICS] = { 0 };
	char line[HEARTBEAT_LINE_MAX];
	uint32_t mv = supply_millivolts();
	int len;

	take(values);
	/* What the access point is called, or its address, is never read here. */
	if (net_is_up()) {
		int rssi = net_rssi();

		/* 0 is net_rssi()'s answer when it could not read the link: no reading, so left empty. */
		if (rssi >= HEARTBEAT_RSSI_MIN && rssi <= HEARTBEAT_RSSI_MAX) {
			set(&values[HB_WIFI_RSSI], rssi);
		}
	}
#if defined(CONFIG_INIT_STACKS) && defined(CONFIG_THREAD_STACK_INFO)
	{
		size_t unused;

		if (k_thread_stack_space_get(&k_sys_work_q.thread, &unused) == 0) {
			set(&values[HB_TIMER_STACK_FREE], (int32_t)unused);
		}
	}
#endif
#if defined(CONFIG_SCHED_THREAD_USAGE_ALL)
	cpu_in_use(&values[HB_CPU_PCT_X100]);
#endif
	if (mv != 0) {
		set(&values[HB_SUPPLY_MV], (int32_t)mv);
	}
	set(&values[HB_USB_POWER], supply_usb_present() ? 1 : 0);
	set(&values[HB_STUCK_RESTARTS], stuck_count());

	len = heartbeat_line(line, sizeof(line), values, BIT_MASK(HB_METRICS) & ~BIT(HB_WIFI_RSSI));
	if (len > 0) {
		cloud_events_add(HEARTBEAT_LINE_TAG, line, (size_t)len);
	}
}

void mflt_on_tick(void)
{
	if (++seconds >= CONFIG_APP_OWN_HEARTBEAT_SECONDS) {
		seconds = 0;
		send_heartbeat();
	}
}

void mflt_heartbeat_now(void)
{
	seconds = 0;
	send_heartbeat();
}

void mflt_on_net_up(void)
{
	k_spinlock_key_t key = k_spin_lock(&lock);

	if (counts.wifi_up_ms == DOWN) {
		counts.wifi_up_ms = k_uptime_get();
	}
	k_spin_unlock(&lock, key);
}

void mflt_on_net_down(void)
{
	int64_t now = k_uptime_get();
	k_spinlock_key_t key = k_spin_lock(&lock);

	counts.wifi_ms += up_until_now(&counts.wifi_up_ms, now);
	counts.wifi_up_ms = DOWN;
	counts.wifi_disconnects++;
	k_spin_unlock(&lock, key);
}

void mflt_note_cloud_connected(void)
{
	int64_t now = k_uptime_get();
	k_spinlock_key_t key = k_spin_lock(&lock);

	if (counts.connected_once) {
		counts.mqtt_reconnects++;
	}
	counts.connected_once = true;
	if (counts.cloud_up_ms == DOWN) {
		counts.cloud_up_ms = now;
	}
	k_spin_unlock(&lock, key);
}

void mflt_note_cloud_lost(void)
{
	int64_t now = k_uptime_get();
	k_spinlock_key_t key = k_spin_lock(&lock);

	counts.cloud_ms += up_until_now(&counts.cloud_up_ms, now);
	counts.cloud_up_ms = DOWN;
	k_spin_unlock(&lock, key);
}

void mflt_note_report(bool sent)
{
	k_spinlock_key_t key = k_spin_lock(&lock);

	if (sent) {
		counts.sync_ok++;
	} else {
		counts.sync_failed++;
	}
	k_spin_unlock(&lock, key);
}

/*
 * Not counted at its start: an update restarts the board, usually within the hour, and that boot's counts
 * are never sent. It counts with its outcome instead, which comes after the restart.
 */
void mflt_note_update_started(void)
{
}

void mflt_note_update_end(enum mflt_update_end end, const char *reason, const char *detail)
{
	k_spinlock_key_t key;

	ARG_UNUSED(reason);
	ARG_UNUSED(detail);
	key = k_spin_lock(&lock);
	switch (end) {
	case MFLT_UPDATE_SUCCEEDED:
		counts.ota_attempts++;
		break;
	case MFLT_UPDATE_REFUSED:
		/* A job the board would not take: no update was tried. */
		counts.ota_refusals++;
		break;
	default:
		/* Failed, or rolled back: as the SDK's ota_failure_count had it. */
		counts.ota_attempts++;
		counts.ota_failures++;
		break;
	}
	k_spin_unlock(&lock, key);
}
