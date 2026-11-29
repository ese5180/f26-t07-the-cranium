#include "boot_diary.h"

#include <stdio.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/sys/util.h>

#include "cloud.h"
#include "console.h"
#if defined(CONFIG_APP_OWN_CRASH_RECORD)
#include "crash_record.h"
#include "own.h"
#endif
#include "store.h"
#include "version.h"

LOG_MODULE_REGISTER(boot_diary, CONFIG_APP_LOG_LEVEL);

#define ENTRIES 8
#define DIARY_MAGIC 0x44494152u
/* The longest wait for AWS IoT's acknowledgement of a crash record not yet sent. */
#define BOOT_DIARY_CRASH_ACK_MS 5000

struct entry {
	char version[16];
	/* Why the boot before this one ended: Zephyr's hwinfo RESET_ bits. */
	uint32_t cause;
	uint8_t stage;
};

static struct {
	uint32_t magic;
	uint32_t boots;
	uint8_t next;
	struct entry entries[ENTRIES];
} diary;

static uint8_t current;

void boot_diary_begin(void)
{
	if (store_read(STORE_BOOT_DIARY, &diary, sizeof(diary)) != 0 || diary.magic != DIARY_MAGIC ||
	    diary.next >= ENTRIES) {
		memset(&diary, 0, sizeof(diary));
		diary.magic = DIARY_MAGIC;
	}

#if defined(CONFIG_APP_OWN_CRASH_RECORD)
	/*
	 * A boot that crashed before it got here, in a driver's start or a SYS_INIT, was never counted and
	 * its crash record has no number: it counts now, so that each crash has a boot of its own.
	 */
	if (own_crash_unnumbered()) {
		diary.boots++;
		(void)own_crash_number(diary.boots);
	}
#endif

	current = diary.next;
	diary.next = (diary.next + 1) % ENTRIES;
	diary.boots++;
	strncpy(diary.entries[current].version, fw_version_running_string(),
		sizeof(diary.entries[current].version) - 1);
	diary.entries[current].version[sizeof(diary.entries[current].version) - 1] = '\0';
	diary.entries[current].cause = console_last_reset_cause();
	diary.entries[current].stage = BOOT_DIARY_MAIN;
	(void)store_write(STORE_BOOT_DIARY, &diary, sizeof(diary));
}

uint32_t boot_diary_boots(void)
{
	return diary.boots;
}

void boot_diary_stage(enum boot_diary_stage stage)
{
	if (diary.entries[current].stage < stage) {
		diary.entries[current].stage = stage;
		(void)store_write(STORE_BOOT_DIARY, &diary, sizeof(diary));
	}
}

void boot_diary_report(void)
{
	static char json[480];
	size_t used = 0;

	used += snprintf(json + used, sizeof(json) - used, "{\"diary\":{\"boots\":%u,\"log\":[",
			 diary.boots);
	/* Oldest first. */
	for (size_t i = 0; i < ENTRIES && used < sizeof(json); i++) {
		const struct entry *entry = &diary.entries[(diary.next + i) % ENTRIES];

		if (entry->version[0] == '\0') {
			continue;
		}
		used += snprintf(json + used, sizeof(json) - used, "%s\"%s/%x/%u\"",
				 json[used - 1] == '[' ? "" : ",", entry->version, entry->cause,
				 entry->stage);
	}
	if (used + 3 < sizeof(json)) {
		strcpy(json + used, "]}}");
		(void)cloud_shadow_report(json);
	}

#if defined(CONFIG_APP_OWN_CRASH_RECORD)
	/*
	 * From 1.22.0, the last crash right after it, in the same buffer (src/own/crash_record.h): on
	 * every connection, as the diary is. The cloud makes one event of each crash, by its boot. Until
	 * AWS IoT has acknowledged a record, the next crash only counts itself in it as lost: so the first
	 * time it waits for that (BOOT_DIARY_CRASH_ACK_MS, on the main loop, once per crash), and a record
	 * that did not get there goes again with the next connection.
	 */
	BUILD_ASSERT(sizeof(json) >= CRASH_RECORD_JSON_MAX, "the crash record must fit the buffer");
	if (own_crash_json(json, sizeof(json)) > 0) {
		if (!own_crash_unsent()) {
			(void)cloud_shadow_report(json);
		} else if (cloud_shadow_report_acked(json, BOOT_DIARY_CRASH_ACK_MS) == 0) {
			own_crash_sent();
		}
	}
#endif
}
