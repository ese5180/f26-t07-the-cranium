/*
 * Host-side tests of src/own/heartbeat_line.c, from 1.22.0: the line of our own hourly heartbeat,
 * which src/own/own_heartbeat.c sends to the board log with the tag "metrics" and the cloud keeps as
 * a time series. The order of the values (the cloud reads them by position), an empty value for one
 * there is none of, signed and unsigned values, and that an hour's line fits the board log's longest
 * text. What goes into the line, test_own_heartbeat.c.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "heartbeat_line.c"

static int failures;
static int checks;

#define CHECK(condition)                                                                     \
	do {                                                                                 \
		checks++;                                                                    \
		if (!(condition)) {                                                          \
			failures++;                                                          \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);         \
		}                                                                            \
	} while (0)

#define CHECK_TEXT(got, want)                                                                \
	do {                                                                                 \
		checks++;                                                                    \
		if (strcmp((got), (want)) != 0) {                                           \
			failures++;                                                          \
			printf("FAIL %s:%d:\n  got  %s\n  want %s\n", __FILE__, __LINE__, (got), \
			       (want));                                                      \
		}                                                                            \
	} while (0)

/* What own_heartbeat.c passes: every value unsigned but the signal. */
#define UNSIGNED_MASK (((1u << HB_METRICS) - 1u) & ~(1u << HB_WIFI_RSSI))

static void set(struct heartbeat_value values[HB_METRICS], enum heartbeat_metric metric, int32_t value)
{
	values[metric].value = value;
	values[metric].set = true;
}

static void an_hour(struct heartbeat_value values[HB_METRICS])
{
	memset(values, 0, sizeof(struct heartbeat_value) * HB_METRICS);
	set(values, HB_INTERVAL_MS, 3600000);
	set(values, HB_CLOUD_CONNECTED_MS, 3598012);
	set(values, HB_WIFI_CONNECTED_MS, 3600000);
	set(values, HB_WIFI_DISCONNECTS, 0);
	set(values, HB_MQTT_RECONNECTS, 0);
	set(values, HB_SYNC_OK, 120);
	set(values, HB_SYNC_FAILED, 0);
	set(values, HB_WIFI_RSSI, -58);
	set(values, HB_CPU_PCT_X100, 1234);
	set(values, HB_TIMER_STACK_FREE, 1024);
	set(values, HB_SUPPLY_MV, 5012);
	set(values, HB_USB_POWER, 1);
	set(values, HB_OTA_ATTEMPTS, 0);
	set(values, HB_OTA_FAILURES, 0);
	set(values, HB_OTA_REFUSALS, 0);
	set(values, HB_STUCK_RESTARTS, 0);
	set(values, HB_CHUNK_RETRIES, 0);
}

static void test_the_order_is_fixed(void)
{
	/* The cloud reads format 1 by position: a new metric goes at the end, never in between. */
	CHECK(HEARTBEAT_LINE_FORMAT == 1);
	CHECK(HB_INTERVAL_MS == 0);
	CHECK(HB_CLOUD_CONNECTED_MS == 1);
	CHECK(HB_WIFI_CONNECTED_MS == 2);
	CHECK(HB_WIFI_DISCONNECTS == 3);
	CHECK(HB_MQTT_RECONNECTS == 4);
	CHECK(HB_SYNC_OK == 5);
	CHECK(HB_SYNC_FAILED == 6);
	CHECK(HB_WIFI_RSSI == 7);
	CHECK(HB_CPU_PCT_X100 == 8);
	CHECK(HB_TIMER_STACK_FREE == 9);
	CHECK(HB_SUPPLY_MV == 10);
	CHECK(HB_USB_POWER == 11);
	CHECK(HB_OTA_ATTEMPTS == 12);
	CHECK(HB_OTA_FAILURES == 13);
	CHECK(HB_OTA_REFUSALS == 14);
	CHECK(HB_STUCK_RESTARTS == 15);
	CHECK(HB_CHUNK_RETRIES == 16);
	CHECK(HB_METRICS == 17);
	CHECK_TEXT(HEARTBEAT_LINE_TAG, "metrics");
}

static void test_an_hour(void)
{
	struct heartbeat_value values[HB_METRICS];
	char line[HEARTBEAT_LINE_MAX];
	int len;

	an_hour(values);
	len = heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK_TEXT(line, "1 3600000,3598012,3600000,0,0,120,0,-58,1234,1024,5012,1,0,0,0,0,0");
	CHECK(len == (int)strlen(line));
}

static void test_what_the_sdk_did_not_have_is_empty(void)
{
	struct heartbeat_value values[HB_METRICS];
	char line[HEARTBEAT_LINE_MAX];

	an_hour(values);
	/* A counter that never moved this hour, a reading that failed, a metric not in the build. */
	values[HB_WIFI_DISCONNECTS].set = false;
	values[HB_SUPPLY_MV].set = false;
	values[HB_CPU_PCT_X100].set = false;
	values[HB_CHUNK_RETRIES].set = false;
	(void)heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK_TEXT(line, "1 3600000,3598012,3600000,,0,120,0,-58,,1024,,1,0,0,0,0,");

	memset(values, 0, sizeof(values));
	(void)heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK_TEXT(line, "1 ,,,,,,,,,,,,,,,,");
}

static void test_signed_and_unsigned(void)
{
	struct heartbeat_value values[HB_METRICS];
	char line[HEARTBEAT_LINE_MAX];

	memset(values, 0, sizeof(values));
	/* A timer past 2^31 ms stays positive; the signal stays negative. */
	set(values, HB_INTERVAL_MS, (int32_t)0xffffffffu);
	set(values, HB_WIFI_RSSI, -127);
	(void)heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK_TEXT(line, "1 4294967295,,,,,,,-127,,,,,,,,,");

	/* Without the mask everything is signed. */
	(void)heartbeat_line(line, sizeof(line), values, 0);
	CHECK_TEXT(line, "1 -1,,,,,,,-127,,,,,,,,,");
}

static void test_an_hour_fits_the_board_log(void)
{
	struct heartbeat_value values[HB_METRICS];
	char line[HEARTBEAT_LINE_MAX];
	int len;

	/* The most an hour can hold: every timer a whole hour and more, every counter in the thousands. */
	for (int i = 0; i < HB_METRICS; i++) {
		set(values, (enum heartbeat_metric)i, 99999);
	}
	set(values, HB_INTERVAL_MS, 9999999);
	set(values, HB_CLOUD_CONNECTED_MS, 9999999);
	set(values, HB_WIFI_CONNECTED_MS, 9999999);
	set(values, HB_WIFI_RSSI, -127);
	len = heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK(len > 0);
	CHECK(len < HEARTBEAT_LINE_MAX);
	/* The board log's longest text is 160 characters (CLOUD_EVENTS_TEXT_MAX). */
	CHECK(HEARTBEAT_LINE_MAX == 160 + 1);
}

static void test_what_does_not_fit_is_not_sent(void)
{
	struct heartbeat_value values[HB_METRICS];
	char line[HEARTBEAT_LINE_MAX];
	int len;

	for (int i = 0; i < HB_METRICS; i++) {
		set(values, (enum heartbeat_metric)i, (int32_t)0xffffffffu);
	}
	/* 17 values of 10 digits: longer than the board log takes. */
	CHECK(heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK) == -1);

	an_hour(values);
	len = heartbeat_line(line, sizeof(line), values, UNSIGNED_MASK);
	CHECK(heartbeat_line(line, (size_t)len, values, UNSIGNED_MASK) == -1);
	CHECK(heartbeat_line(line, (size_t)len + 1, values, UNSIGNED_MASK) == len);
	CHECK(heartbeat_line(line, 1, values, UNSIGNED_MASK) == -1);
}

int main(void)
{
	test_the_order_is_fixed();
	test_an_hour();
	test_what_the_sdk_did_not_have_is_empty();
	test_signed_and_unsigned();
	test_an_hour_fits_the_board_log();
	test_what_does_not_fit_is_not_sent();

	printf("heartbeat_line_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
