/*
 * Our own diagnostics (#365), on a firmware with src/own (the Makefile's SIM_OWN): what the boot diary
 * (src/boot_diary.c) and the hourly heartbeat (src/own/own_heartbeat.c, included here so that a restart
 * can clear its RAM) take from cloud.c, console.c, net.c and supply.c, on the simulated board. A shadow
 * report goes to the simulated cloud's shadow; cloud_shadow_report_acked() is acknowledged unless the
 * scenario has the acknowledgement lost (it still lands, as when the PUBACK never gets back). The
 * heartbeat's board-log line is console_fakes.c's cloud_events_add(), which sim_board.c sends to the
 * protocol.
 */
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include <zephyr/kernel.h>

#include "cJSON.h"
#include "cloud.h"
#include "console.h"
#include "sim.h"
#include "sim_own.h"

#include <zephyr/sys/util.h>
/* Zephyr's, which the host stubs leave out (test_own_heartbeat.c does the same). */
#ifndef BIT_MASK
#define BIT_MASK(n) (BIT(n) - 1UL)
#endif

#include "own_heartbeat.c"

bool cloud_is_connected(void);

static bool ack_lost;

void sim_own_ack_lost(bool lost)
{
	ack_lost = lost;
}

/* cloud.c's shadow_report(): the reported document, and Memfault's (our heartbeat's) count of it. */
static int report(const char *reported_json, bool acked)
{
	cJSON *reported;
	cJSON *fields;
	bool sent = cloud_is_connected();

	if (sent) {
		reported = cJSON_Parse(reported_json);
		if (reported == NULL) {
			return -EINVAL;
		}
		fields = cJSON_CreateObject();
		cJSON_AddRawToObject(fields, "reported", reported_json);
		cJSON_AddBoolToObject(fields, "waits_for_ack", acked);
		cJSON_AddBoolToObject(fields, "acked", acked && !ack_lost);
		sim_emit("shadow_report", fields);
		sim_cloud_shadow_report(reported);
	}
	mflt_note_report(sent);
	return sent ? 0 : -ENOTCONN;
}

int cloud_shadow_report(const char *reported_json)
{
	return report(reported_json, false);
}

int cloud_shadow_report_acked(const char *reported_json, int32_t wait_ms)
{
	int err = report(reported_json, true);

	(void)wait_ms;
	return err == 0 && ack_lost ? -ETIMEDOUT : err;
}

/* console.c's: why the last boot ended, as Zephyr's hwinfo RESET_ bits. */
static uint32_t reset_cause;

void sim_own_reset_cause(const char *reason)
{
	if (strcmp(reason, "reset pin") == 0) {
		reset_cause = 0x1;
	} else if (strcmp(reason, "software") == 0) {
		reset_cause = 0x2;
	} else {
		reset_cause = 0;
	}
}

uint32_t console_last_reset_cause(void)
{
	return reset_cause;
}

int net_rssi(void)
{
	return -51;
}

uint32_t supply_millivolts(void)
{
	return 5012;
}

bool supply_usb_present(void)
{
	return true;
}

/* What a restart clears of the heartbeat: it starts again at zero, with both links down. */
void sim_own_restart(void)
{
	memset(&counts, 0, sizeof(counts));
	counts.cloud_up_ms = DOWN;
	counts.wifi_up_ms = DOWN;
	seconds = 0;
}
