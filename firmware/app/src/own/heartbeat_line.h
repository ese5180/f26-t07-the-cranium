/*
 * Our own hourly heartbeat, from 1.22.0 (docs/memfault.md, "Our own crash record and heartbeat"):
 * stage 3 of our own diagnostics (docs/own-observability.md). src/own/own_heartbeat.c counts what this
 * firmware does, with no Memfault code, and once an hour sends it to the board log as one line with the
 * tag "metrics", which the cloud keeps as a time series of the board's:
 *
 *   1 3600000,3598012,3600000,0,0,120,0,-58,312,1024,5012,1,0,0,0,0,
 *
 * The format number, a space, then the values in the order of enum heartbeat_metric, comma-separated,
 * each empty when there is none this hour (a reading that failed, or one this build does not take). A
 * new metric goes at the end, and a new format number only when one changes its meaning or is
 * taken out, so the cloud reads every format it has ever seen. Digits, commas and a minus: nothing
 * a person typed and nothing secret, so the line is sent as it is.
 */

#ifndef HEARTBEAT_LINE_H_
#define HEARTBEAT_LINE_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define HEARTBEAT_LINE_FORMAT 1
#define HEARTBEAT_LINE_TAG    "metrics"

/* The values of format 1, in their order. The cloud has the same list (cloud/api/src/lib/metrics.mjs). */
enum heartbeat_metric {
	/* The heartbeat's length, ms. */
	HB_INTERVAL_MS,
	/* Connected to AWS IoT, ms. */
	HB_CLOUD_CONNECTED_MS,
	/* Associated to Wi-Fi, ms. */
	HB_WIFI_CONNECTED_MS,
	HB_WIFI_DISCONNECTS,
	HB_MQTT_RECONNECTS,
	/* Shadow reports that got out, and those that did not. */
	HB_SYNC_OK,
	HB_SYNC_FAILED,
	/* The Wi-Fi signal, dBm, at the last reading: HEARTBEAT_RSSI_MIN to HEARTBEAT_RSSI_MAX. */
	HB_WIFI_RSSI,
	/*
	 * CPU in use since the last heartbeat, hundredths of a percent: the kernel's run-time statistics
	 * (CONFIG_SCHED_THREAD_USAGE_ALL), the cycles not spent in the idle thread.
	 */
	HB_CPU_PCT_X100,
	/* The least free stack of the system work queue's thread, bytes. */
	HB_TIMER_STACK_FREE,
	/* Supply voltage, mV, and whether USB powers the board. */
	HB_SUPPLY_MV,
	HB_USB_POWER,
	/* Updates that ended in the hour, then those that failed or rolled back, and jobs refused. */
	HB_OTA_ATTEMPTS,
	HB_OTA_FAILURES,
	HB_OTA_REFUSALS,
	HB_STUCK_RESTARTS,
	/* Memfault chunks sent again: only in a build with Memfault, so none from our own heartbeat. */
	HB_CHUNK_RETRIES,
	HB_METRICS,
};

/* The signal the cloud reads (cloud/api/src/lib/metrics.mjs); a reading outside it is left empty. */
#define HEARTBEAT_RSSI_MIN (-127)
#define HEARTBEAT_RSSI_MAX (-1)

struct heartbeat_value {
	int32_t value;
	bool set;
};

/*
 * The longest line, with its NUL: the board log's longest text (CLOUD_EVENTS_TEXT_MAX). An hour's
 * values take about 70 characters; a line that does not fit is not sent, rather than cut in a number.
 */
#define HEARTBEAT_LINE_MAX 161

/*
 * The line of these values, without "[metrics] " and without a newline. Returns its length, or -1 if
 * it does not fit. A value marked unsigned (unsigned_mask, bit per metric) is printed as one.
 */
int heartbeat_line(char *buf, size_t len, const struct heartbeat_value values[HB_METRICS],
		   uint32_t unsigned_mask);

#endif /* HEARTBEAT_LINE_H_ */
