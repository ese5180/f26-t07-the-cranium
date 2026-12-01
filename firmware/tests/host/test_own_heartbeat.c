/*
 * Host-side tests of src/own/own_heartbeat.c, from 1.22.4: what our own hourly heartbeat counts, with
 * no Memfault code, and the line it sends to the board log. The calls of mflt.h that count, how long
 * each link was up in the hour, that each heartbeat starts again at zero, the memfault command's
 * heartbeat now, and the readings that may be missing. The real file is included; the clock, the
 * links, the supply and the board log are fakes.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <zephyr/sys/util.h>
#ifndef BIT_MASK
#define BIT_MASK(n) (BIT(n) - 1UL)
#endif

/* The kernel's run-time statistics of the whole CPU, as CONFIG_SCHED_THREAD_USAGE_ALL has them. */
#define CONFIG_SCHED_THREAD_USAGE_ALL 1
typedef struct {
	uint64_t execution_cycles;
	uint64_t total_cycles;
	uint64_t idle_cycles;
} k_thread_runtime_stats_t;
static int stats_result = -22;
static k_thread_runtime_stats_t cpu_stats;

int k_thread_runtime_stats_all_get(k_thread_runtime_stats_t *stats)
{
	*stats = cpu_stats;
	return stats_result;
}

#include "own_heartbeat.c"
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

/* ---- fakes ---------------------------------------------------------------------------------- */

static long long now_ms;
static bool net_up;
static int rssi = -58;
static uint32_t millivolts = 5012;
static bool usb = true;
static uint8_t stuck;
static char last_tag[16];
static char last_line[HEARTBEAT_LINE_MAX];
static int lines;

long long k_uptime_get(void)
{
	return now_ms;
}

bool net_is_up(void)
{
	return net_up;
}

int net_rssi(void)
{
	return rssi;
}

uint8_t stuck_count(void)
{
	return stuck;
}

uint32_t supply_millivolts(void)
{
	return millivolts;
}

bool supply_usb_present(void)
{
	return usb;
}

void cloud_events_add(const char *tag, const char *text, size_t length)
{
	snprintf(last_tag, sizeof(last_tag), "%s", tag);
	snprintf(last_line, sizeof(last_line), "%.*s", (int)length, text);
	lines++;
}

/* The main loop's ticks, one a second, up to that time. */
static void tick_until(long long ms)
{
	while (now_ms + 1000 <= ms) {
		now_ms += 1000;
		mflt_on_tick();
	}
	now_ms = ms;
}

/* ---- tests ---------------------------------------------------------------------------------- */

static void test_an_hour_of_a_board(void)
{
	/* Wi-Fi at 1 s, AWS IoT at 2 s, lost at 5 s and back at 6 s, Wi-Fi lost at 10 s and back at 11 s. */
	tick_until(1000);
	net_up = true;
	mflt_on_net_up();
	tick_until(2000);
	mflt_note_cloud_connected();
	mflt_note_report(true);
	mflt_note_report(true);
	mflt_note_report(false);
	tick_until(5000);
	mflt_note_cloud_lost();
	tick_until(6000);
	mflt_note_cloud_connected();
	mflt_note_report(true);
	tick_until(10000);
	mflt_on_net_down();
	tick_until(11000);
	mflt_on_net_up();
	/*
	 * A job refused, and three updates that ended: one failed, one rolled back, one that succeeded. An
	 * update counts with its outcome, not when it starts: its restart would lose that.
	 */
	mflt_note_update_started();
	mflt_note_update_end(MFLT_UPDATE_REFUSED, "incompatible_board", "job");
	mflt_note_update_end(MFLT_UPDATE_FAILED, "digest_mismatch", "job");
	mflt_note_update_end(MFLT_UPDATE_ROLLED_BACK, "rolled_back", "job");
	mflt_note_update_end(MFLT_UPDATE_SUCCEEDED, "succeeded", "1.22.4+0");

	tick_until(3599000);
	CHECK(lines == 0);
	tick_until(3600000);
	CHECK(lines == 1);
	CHECK_TEXT(last_tag, "metrics");
	/*
	 * An hour; AWS IoT 3 s then from 6 s on; Wi-Fi 9 s then from 11 s on; one disconnect, one
	 * reconnect; 3 reports out, 1 not; the signal; no CPU (the kernel's statistics did not answer) and
	 * no stack reading here; the supply, USB; 3 updates, 2 of them failed, 1 refusal; not stuck; no
	 * Memfault chunks.
	 */
	CHECK_TEXT(last_line, "1 3600000,3597000,3598000,1,1,3,1,-58,,,5012,1,3,2,1,0,");
}

static void test_the_next_hour_starts_at_zero(void)
{
	/* Both links stayed up the whole hour, and nothing else happened. */
	lines = 0;
	tick_until(7200000);
	CHECK(lines == 1);
	CHECK_TEXT(last_line, "1 3600000,3600000,3600000,0,0,0,0,-58,,,5012,1,0,0,0,0,");
}

static void test_every_connection_after_the_first_is_a_reconnect(void)
{
	/* The first was in the first hour: from then on each one counts, also one with no loss before it. */
	now_ms = 7200500;
	mflt_note_cloud_lost();
	mflt_on_net_down();
	net_up = false;
	mflt_heartbeat_now();
	CHECK(counts.connected_once);
	now_ms = 7201000;
	net_up = true;
	mflt_on_net_up();
	mflt_note_cloud_connected();
	/* A second "connected" with no loss between: counted, and the time does not start again. */
	mflt_note_cloud_connected();
	now_ms = 7202000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1500,1000,1000,0,2,0,0,-58,,,5012,1,0,0,0,0,");
}

static void test_the_memfault_command_takes_one_now(void)
{
	/* Down since the last: nothing up, no signal; the hour starts again from the command. */
	lines = 0;
	now_ms = 7202000;
	mflt_note_cloud_lost();
	mflt_on_net_down();
	net_up = false;
	/* Ten seconds of the main loop's ticks since the last: the hour has begun to run. */
	tick_until(7212000);
	CHECK(seconds == 10);
	mflt_heartbeat_now();
	CHECK(lines == 1);
	CHECK_TEXT(last_line, "1 10000,0,0,1,0,0,0,,,,5012,1,0,0,0,0,");
	/* The next one an hour after the command, not after the last tick's hour. */
	tick_until(7212000 + 3599000);
	CHECK(lines == 1);
	tick_until(7212000 + 3600000);
	CHECK(lines == 2);
}

static void test_readings_that_fail_are_empty(void)
{
	/* The SAADC did not answer: no supply; on battery USB is 0; a board that has been stuck. */
	millivolts = 0;
	usb = false;
	stuck = 2;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,,0,0,0,0,2,");
	millivolts = 5012;
	usb = true;
	stuck = 0;
}

static void test_wifi_up_again_does_not_start_its_time_again(void)
{
	/* Up at t, and up again 5 s later (another address, a second event) with no down between. */
	long long t = now_ms + 1000;

	now_ms = t;
	net_up = true;
	mflt_heartbeat_now();
	mflt_on_net_up();
	now_ms = t + 5000;
	mflt_on_net_up();
	now_ms = t + 8000;
	mflt_heartbeat_now();
	/* 8 s, all of them on Wi-Fi, and no drop. */
	CHECK_TEXT(last_line, "1 8000,0,8000,0,0,0,0,-58,,,5012,1,0,0,0,0,");
	/* Down again, and a heartbeat that takes the drop: the next test starts from nothing. */
	mflt_on_net_down();
	net_up = false;
	mflt_heartbeat_now();
}

static void test_a_signal_that_could_not_be_read_is_empty(void)
{
	/* net_rssi() says 0 when it cannot read the link, and nothing outside -127 to -1 is a reading. */
	net_up = true;
	mflt_on_net_up();
	rssi = 0;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,1000,0,0,0,0,,,,5012,1,0,0,0,0,");
	rssi = -128;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,1000,0,0,0,0,,,,5012,1,0,0,0,0,");
	rssi = 3;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,1000,0,0,0,0,,,,5012,1,0,0,0,0,");
	/* Its ends are readings. */
	rssi = -127;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,1000,0,0,0,0,-127,,,5012,1,0,0,0,0,");
	rssi = -1;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,1000,0,0,0,0,-1,,,5012,1,0,0,0,0,");
	rssi = -58;
	/* Down again, and a heartbeat that takes the drop: the next test starts from nothing. */
	mflt_on_net_down();
	net_up = false;
	mflt_heartbeat_now();
}

static void test_an_update_that_restarts_counts_after_it(void)
{
	/* Wi-Fi is down since the last test: no time on it, no signal. */
	/* The download starts, and the update restarts the board: nothing of it in this boot's hour. */
	now_ms += 1000;
	mflt_heartbeat_now();
	mflt_note_update_started();
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,0,0,0,0,");
	/* After the restart, its outcome: one update, not failed. */
	mflt_note_update_end(MFLT_UPDATE_SUCCEEDED, "succeeded", "1.22.4+0");
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,1,0,0,0,");
	/* One that was interrupted by the restart is an update that failed. */
	mflt_note_update_end(MFLT_UPDATE_FAILED, "interrupted", "job");
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,1,1,0,0,");
}

static void test_the_cpu_since_the_last_heartbeat(void)
{
	/* 1,000,000 cycles since the start, 250,000 of them not idle: 25.00 %. */
	stats_result = 0;
	cpu_stats.execution_cycles = 1000000u;
	cpu_stats.total_cycles = 250000u;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,2500,,5012,1,0,0,0,0,");

	/* Only what came since: 3,000,000 more cycles, 30,000 more busy: 1.00 %, not the total's 7. */
	cpu_stats.execution_cycles = 4000000u;
	cpu_stats.total_cycles = 280000u;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,100,,5012,1,0,0,0,0,");

	/* All of it busy, past 32 bits of cycles: 100.00 %. */
	cpu_stats.execution_cycles = 4000000u + 0x200000000ull;
	cpu_stats.total_cycles = 280000u + 0x200000000ull;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,10000,,5012,1,0,0,0,0,");

	/* The counters did not move, or went back: no reading, and the next one from where they are. */
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,0,0,0,0,");
	cpu_stats.execution_cycles = 10u;
	cpu_stats.total_cycles = 5u;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,0,0,0,0,");

	/* Statistics that do not answer: empty. */
	stats_result = -22;
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 1000,0,0,0,0,0,0,,,,5012,1,0,0,0,0,");
}

static void test_a_down_link_never_runs_backwards(void)
{
	/* Lost twice, and a Wi-Fi down with no up before it: nothing counted twice, nothing negative. */
	now_ms += 1000;
	mflt_note_cloud_lost();
	mflt_note_cloud_lost();
	mflt_on_net_down();
	now_ms += 1000;
	mflt_heartbeat_now();
	CHECK_TEXT(last_line, "1 2000,0,0,1,0,0,0,,,,5012,1,0,0,0,0,");
}

int main(void)
{
	test_an_hour_of_a_board();
	test_the_next_hour_starts_at_zero();
	test_every_connection_after_the_first_is_a_reconnect();
	test_the_memfault_command_takes_one_now();
	test_readings_that_fail_are_empty();
	test_wifi_up_again_does_not_start_its_time_again();
	test_a_signal_that_could_not_be_read_is_empty();
	test_an_update_that_restarts_counts_after_it();
	test_the_cpu_since_the_last_heartbeat();
	test_a_down_link_never_runs_backwards();

	printf("own_heartbeat_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
