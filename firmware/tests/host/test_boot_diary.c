/*
 * Host-side tests of src/boot_diary.c, from 1.22.0 also the part of the crash record that is not the
 * fault handler's: boot_diary_begin() numbers a crash from before main() with the boot that crashed and
 * counts this one after it, and boot_diary_report() sends the record after the diary, waiting for AWS
 * IoT's acknowledgement while the record is not yet sent, and marks it sent only once it has one. The
 * real file is included; storage, the shadow, the version, the reset cause and own.h's crash record are
 * fakes.
 */

#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "boot_diary.c"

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

/* ---- fakes ---------------------------------------------------------------------------------- */

/* The diary's place in storage, which outlives a restart. */
static unsigned char stored[sizeof(diary)];
static bool stored_ok;

int store_read(enum store_id id, void *data, size_t size)
{
	CHECK(id == STORE_BOOT_DIARY);
	CHECK(size == sizeof(stored));
	if (!stored_ok) {
		return -2;
	}
	memcpy(data, stored, size);
	return 0;
}

int store_write(enum store_id id, const void *data, size_t size)
{
	CHECK(id == STORE_BOOT_DIARY);
	CHECK(size == sizeof(stored));
	memcpy(stored, data, size);
	stored_ok = true;
	return 0;
}

uint32_t console_last_reset_cause(void)
{
	return 0x4;
}

const char *fw_version_running_string(void)
{
	return "1.22.0+0";
}

/* What went to the shadow, in order, and whether each waited for its acknowledgement. */
#define SENT_MAX 8
static char sent[SENT_MAX][480];
static bool waited[SENT_MAX];
static int reports;
static int ack_result;

static void keep(const char *json, bool acked)
{
	if (reports < SENT_MAX) {
		snprintf(sent[reports], sizeof(sent[reports]), "%s", json);
		waited[reports] = acked;
	}
	reports++;
}

int cloud_shadow_report(const char *reported_json)
{
	keep(reported_json, false);
	return 0;
}

int cloud_shadow_report_acked(const char *reported_json, int32_t wait_ms)
{
	CHECK(wait_ms == BOOT_DIARY_CRASH_ACK_MS);
	keep(reported_json, true);
	return ack_result;
}

/* The crash record in RAM that outlives the reset (own_crash.c). */
static struct {
	bool there;
	uint32_t boot;
	bool sent;
} record;
static int marked_sent;

int own_crash_json(char *buf, size_t len)
{
	if (!record.there) {
		return 0;
	}
	CHECK(len >= CRASH_RECORD_JSON_MAX);
	return snprintf(buf, len, "{\"crash\":{\"f\":1,\"boot\":%u}}", (unsigned int)record.boot);
}

bool own_crash_unnumbered(void)
{
	return record.there && record.boot == 0;
}

bool own_crash_number(uint32_t boot)
{
	if (!own_crash_unnumbered() || boot == 0) {
		return false;
	}
	record.boot = boot;
	return true;
}

bool own_crash_unsent(void)
{
	return record.there && !record.sent;
}

void own_crash_sent(void)
{
	marked_sent++;
	if (record.there) {
		record.sent = true;
	}
}

/* ---- tests ---------------------------------------------------------------------------------- */

/* A restart: the diary's RAM starts again, storage and the crash record stay. */
static void restart(void)
{
	memset(&diary, 0, sizeof(diary));
	current = 0;
	reports = 0;
	marked_sent = 0;
	ack_result = 0;
	memset(sent, 0, sizeof(sent));
	memset(waited, 0, sizeof(waited));
}

static void factory_new(void)
{
	restart();
	memset(stored, 0, sizeof(stored));
	stored_ok = false;
	memset(&record, 0, sizeof(record));
}

static void test_no_crash_no_crash_sent(void)
{
	factory_new();
	boot_diary_begin();
	CHECK(boot_diary_boots() == 1);
	boot_diary_report();
	CHECK(reports == 1);
	CHECK(strncmp(sent[0], "{\"diary\":{\"boots\":1,\"log\":[\"1.22.0+0/4/1\"]}}", 480) == 0);
	CHECK(!waited[0]);
	CHECK(marked_sent == 0);
}

static void test_the_crash_goes_after_the_diary_and_is_marked_sent_once_acknowledged(void)
{
	factory_new();
	boot_diary_begin();
	/* This boot crashes; the next one reports it. */
	record.there = true;
	record.boot = boot_diary_boots();
	restart();
	boot_diary_begin();
	CHECK(boot_diary_boots() == 2);
	CHECK(record.boot == 1);

	/* AWS IoT does not answer in time: the record is sent, not marked, and goes again next time. */
	ack_result = -116;
	boot_diary_report();
	CHECK(reports == 2);
	CHECK(strncmp(sent[0], "{\"diary\":", 9) == 0);
	CHECK(strcmp(sent[1], "{\"crash\":{\"f\":1,\"boot\":1}}") == 0);
	CHECK(waited[1]);
	CHECK(marked_sent == 0);
	CHECK(own_crash_unsent());

	/* The next connection: acknowledged, so it is sent. */
	reports = 0;
	ack_result = 0;
	boot_diary_report();
	CHECK(reports == 2);
	CHECK(waited[1]);
	CHECK(marked_sent == 1);
	CHECK(!own_crash_unsent());

	/* From then on it still goes with every connection, without the wait. */
	reports = 0;
	boot_diary_report();
	CHECK(reports == 2);
	CHECK(strcmp(sent[1], "{\"crash\":{\"f\":1,\"boot\":1}}") == 0);
	CHECK(!waited[1]);
	CHECK(marked_sent == 1);
}

static void test_a_crash_before_main_takes_the_boot_that_crashed(void)
{
	factory_new();
	boot_diary_begin();
	boot_diary_begin();
	CHECK(boot_diary_boots() == 2);

	/* Boot 3 crashes in a driver's start, before main(): its record has no number. */
	restart();
	record.there = true;
	record.boot = 0;
	boot_diary_begin();
	/* It is boot 3, and this one is 4. */
	CHECK(record.boot == 3);
	CHECK(boot_diary_boots() == 4);
	CHECK(!own_crash_unnumbered());
	boot_diary_report();
	CHECK(strcmp(sent[1], "{\"crash\":{\"f\":1,\"boot\":3}}") == 0);
	CHECK(strstr(sent[0], "\"boots\":4,") != NULL);

	/* The next boot leaves a numbered record alone and counts one boot. */
	restart();
	boot_diary_begin();
	CHECK(record.boot == 3);
	CHECK(boot_diary_boots() == 5);

	/* Without a record nothing is numbered either. */
	memset(&record, 0, sizeof(record));
	restart();
	boot_diary_begin();
	CHECK(boot_diary_boots() == 6);
}

int main(void)
{
	test_no_crash_no_crash_sent();
	test_the_crash_goes_after_the_diary_and_is_marked_sent_once_acknowledged();
	test_a_crash_before_main_takes_the_boot_that_crashed();

	printf("boot_diary_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
