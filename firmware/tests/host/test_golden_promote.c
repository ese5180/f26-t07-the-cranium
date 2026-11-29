/*
 * Host-side tests of a golden image promotion as the board takes it: the real src/ota/ota.c and
 * src/ota/golden_promote.c together, as the nRF7002 DK builds them (CONFIG_APP_GOLDEN_PROMOTE, no
 * button for a job), against a fake of the external flash's two golden sectors, the bootloader's API,
 * the download library, PSA and the cloud. The bootloader's own part is test_golden_record.c's.
 *
 * Built twice: golden_promote_tests without Bluetooth, and golden_promote_bt_tests with
 * CONFIG_APP_BT_OTA, as the nRF7002 DK ships, where a Bluetooth window also goes through ota.c's own
 * ota_bt_enter() and ota_bt_leave() (src/bt/bt_ota.c is not in it: the three calls ota.c makes into
 * it are stubs here).
 *
 * #345: a promotion that the cloud cancels after the board took it must not be sealed. Up to 1.19.4 the
 * board wrote the record into the request sector as it answered IN_PROGRESS, and restarted 10 s later,
 * so the bootloader sealed it whatever the cloud said meanwhile. From 1.19.5 nothing is written before
 * the job is looked at once more, as an update is before its restart.
 */

#define CONFIG_APP_LOG_LEVEL             0
#define CONFIG_APP_DOWNLOAD_SEC_TAG      202
#define CONFIG_APP_OTA_DOWNLOAD_ATTEMPTS 5
#define CONFIG_APP_GOLDEN_PROMOTE        1

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ota.c"
#include "golden_promote.c"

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

#define URL_PREFIX "https://fw-bucket.example.invalid/firmware/"

/*
 * golden_promote.c's LAST_LOOK_SECONDS: the idle seconds from the IN_PROGRESS answer to the last look.
 * Written out, so that this file also builds on the code before it, and fails there.
 */
#define LOOK_SECONDS    20
#define BEFORE_THE_LOOK (LOOK_SECONDS - 1)
#if defined(LAST_LOOK_SECONDS)
BUILD_ASSERT(LAST_LOOK_SECONDS == LOOK_SECONDS, "the wait before the last look changed");
#endif

static struct {
	/* The external flash: the request and info sectors, after golden_partition. */
	uint8_t request[GOLDEN_EXT_SECTOR];
	uint8_t info[GOLDEN_EXT_SECTOR];
	int request_writes;

	/* The cloud. */
	bool cloud_up;
	int next_requests;
	int job_updates;
	char last_job[OTA_JOB_ID_MAX + 1];
	char last_update[256];

	/* app_restart(), sys_reboot() and what ota.c starts. */
	int restarts;
	int restart_why;
	int reboots;
	int downloads;
} fake;

/* ---- the external flash ------------------------------------------------------------------- */

static uint8_t *sector(off_t offset, size_t len)
{
	if (offset >= GOLDEN_REQUEST_OFFSET && offset + (off_t)len <= GOLDEN_REQUEST_OFFSET + GOLDEN_EXT_SECTOR) {
		return fake.request + (offset - GOLDEN_REQUEST_OFFSET);
	}
	if (offset >= GOLDEN_INFO_OFFSET && offset + (off_t)len <= GOLDEN_INFO_OFFSET + GOLDEN_EXT_SECTOR) {
		return fake.info + (offset - GOLDEN_INFO_OFFSET);
	}
	return NULL;
}

int flash_read(const struct device *dev, off_t offset, void *data, size_t len)
{
	uint8_t *at = sector(offset, len);

	ARG_UNUSED(dev);
	if (at == NULL) {
		return -EINVAL;
	}
	memcpy(data, at, len);
	return 0;
}

int flash_write(const struct device *dev, off_t offset, const void *data, size_t len)
{
	uint8_t *at = sector(offset, len);

	ARG_UNUSED(dev);
	if (at == NULL) {
		return -EINVAL;
	}
	/* NOR flash: a write only clears bits. */
	for (size_t i = 0; i < len; i++) {
		at[i] &= ((const uint8_t *)data)[i];
	}
	if (at >= fake.request && at < fake.request + sizeof(fake.request)) {
		fake.request_writes++;
	}
	return 0;
}

int flash_erase(const struct device *dev, off_t offset, size_t size)
{
	uint8_t *at = sector(offset, size);

	ARG_UNUSED(dev);
	if (at == NULL || size != GOLDEN_EXT_SECTOR) {
		return -EINVAL;
	}
	memset(at, 0xff, size);
	return 0;
}

const struct device host_uart;

bool device_is_ready(const struct device *dev)
{
	ARG_UNUSED(dev);
	return true;
}

static bool request_sector_holds_a_record(void)
{
	struct golden_record record;

	return golden_record_parse(fake.request, GOLDEN_RECORD_SIZE, &record);
}

/* The bootloader at a start: a record with no answer yet is sealed (its own checks are not here). */
static void bootloader_starts(void)
{
	uint32_t word;

	memcpy(&word, fake.request + GOLDEN_STATUS_OFFSET, sizeof(word));
	if (request_sector_holds_a_record() && word == 0xffffffffu) {
		word = golden_status_word(GOLDEN_STATUS_SEALED);
		memcpy(fake.request + GOLDEN_STATUS_OFFSET, &word, sizeof(word));
		memcpy(fake.info, fake.request, GOLDEN_RECORD_SIZE);
	}
}

/* ---- the bootloader's API, the download library and PSA, for ota.c ------------------------ */

enum image_compat_verdict image_compat_check_slot(uint8_t area_id, struct image_compat *found)
{
	ARG_UNUSED(area_id);
	memset(found, 0, sizeof(*found));
	return IMAGE_COMPAT_OK;
}

int boot_read_bank_header(uint8_t area_id, struct mcuboot_img_header *header, size_t header_size)
{
	ARG_UNUSED(area_id);
	ARG_UNUSED(header);
	ARG_UNUSED(header_size);
	return -EIO;
}

int mcuboot_swap_type_multi(int image_index)
{
	ARG_UNUSED(image_index);
	return BOOT_SWAP_TYPE_NONE;
}

int boot_request_upgrade_multi(int image_index, int permanent)
{
	ARG_UNUSED(image_index);
	ARG_UNUSED(permanent);
	return 0;
}

int boot_erase_img_bank(uint8_t area_id)
{
	ARG_UNUSED(area_id);
	return 0;
}

int boot_write_img_confirmed(void)
{
	return 0;
}

bool boot_is_img_confirmed(void)
{
	return true;
}

int flash_area_open(uint8_t id, const struct flash_area **area)
{
	static const struct flash_area primary = { .fa_size = 0xe4000 };

	ARG_UNUSED(id);
	*area = &primary;
	return 0;
}

int flash_area_read(const struct flash_area *area, long offset, void *data, size_t length)
{
	ARG_UNUSED(area);
	ARG_UNUSED(offset);
	memset(data, 0x77, length);
	return 0;
}

void flash_area_close(const struct flash_area *area)
{
	ARG_UNUSED(area);
}

int fota_download_init(fota_download_callback_t callback)
{
	ARG_UNUSED(callback);
	return 0;
}

int fota_download_start(const char *host, const char *file, int sec_tag, uint8_t pdn_id,
			size_t fragment_size)
{
	ARG_UNUSED(host);
	ARG_UNUSED(file);
	ARG_UNUSED(sec_tag);
	ARG_UNUSED(pdn_id);
	ARG_UNUSED(fragment_size);
	fake.downloads++;
	return 0;
}

int fota_download_cancel(void)
{
	return 0;
}

psa_status_t psa_crypto_init(void)
{
	return PSA_SUCCESS;
}

psa_status_t psa_hash_setup(psa_hash_operation_t *operation, int algorithm)
{
	ARG_UNUSED(operation);
	ARG_UNUSED(algorithm);
	return -1;
}

psa_status_t psa_hash_update(psa_hash_operation_t *operation, const uint8_t *data, size_t length)
{
	ARG_UNUSED(operation);
	ARG_UNUSED(data);
	ARG_UNUSED(length);
	return -1;
}

psa_status_t psa_hash_finish(psa_hash_operation_t *operation, uint8_t *digest, size_t size,
			     size_t *length)
{
	ARG_UNUSED(operation);
	ARG_UNUSED(digest);
	ARG_UNUSED(size);
	ARG_UNUSED(length);
	return -1;
}

psa_status_t psa_hash_abort(psa_hash_operation_t *operation)
{
	ARG_UNUSED(operation);
	return -1;
}

/* ---- the rest of the application ---------------------------------------------------------- */

void host_log_panic(void)
{
}

void sys_reboot(int type)
{
	ARG_UNUSED(type);
	fake.reboots++;
}

void app_restart(int why)
{
	fake.restarts++;
	fake.restart_why = why;
}

int store_read(enum store_id id, void *data, size_t size)
{
	ARG_UNUSED(id);
	ARG_UNUSED(data);
	ARG_UNUSED(size);
	return -ENOENT;
}

int store_write(enum store_id id, const void *data, size_t size)
{
	ARG_UNUSED(id);
	ARG_UNUSED(data);
	ARG_UNUSED(size);
	return 0;
}

int store_erase(enum store_id id)
{
	ARG_UNUSED(id);
	return 0;
}

const struct identity_settings *identity_settings_get(void)
{
	static const struct identity_settings settings = {
		.endpoint = "example.invalid",
		.download_url_prefix = URL_PREFIX,
	};

	return &settings;
}

void health_trial_begin(void)
{
}

void health_trial_passed(void)
{
}

void cloud_disconnect(void)
{
}

bool cloud_is_connected(void)
{
	return fake.cloud_up;
}

/* Over Wi-Fi: ota.c confirms a trial only on a connection that is not relayed over Bluetooth. */
bool cloud_is_relayed(void)
{
	return false;
}

int cloud_jobs_request_next(void)
{
	if (!fake.cloud_up) {
		return -ENOTCONN;
	}
	fake.next_requests++;
	return 0;
}

int cloud_jobs_update(const char *job_id, const char *body_json)
{
	fake.job_updates++;
	strncpy(fake.last_update, body_json, sizeof(fake.last_update) - 1);
	strncpy(fake.last_job, job_id, sizeof(fake.last_job) - 1);
	return 0;
}

int app_event_post(const struct app_event *event)
{
	ARG_UNUSED(event);
	return 0;
}

#if defined(CONFIG_APP_BT_OTA)
/* What ota.c tells src/bt/bt_ota.c: nothing here depends on it. */
void bt_ota_on_boot(bool on_trial, bool has_trailer, bool job_record)
{
	ARG_UNUSED(on_trial);
	ARG_UNUSED(has_trailer);
	ARG_UNUSED(job_record);
}

void bt_ota_on_cloud_proof(void)
{
}

void bt_ota_on_cloud_up(void)
{
}
#endif

/* ---- the board and the cloud -------------------------------------------------------------- */

/* A start: RAM is new, the flash and the cloud are as they were. */
static void board_starts(void)
{
	bootloader_starts();
	memset(&ota, 0, sizeof(ota));
	memset(&golden, 0, sizeof(golden));
	CHECK(ota_init() == 0);
	ota_on_cloud_up();
}

/* A board that runs 0.0.0+0 (the host build's version) and has never had a golden promotion. */
static void a_board_on_the_cloud(void)
{
	memset(&fake, 0, sizeof(fake));
	memset(fake.request, 0xff, sizeof(fake.request));
	memset(fake.info, 0xff, sizeof(fake.info));
	fake.cloud_up = true;
	board_starts();
}

static void reply_arrives(const char *json)
{
	static struct ota_job read;
	enum ota_job_result result = ota_job_parse(json, strlen(json), URL_PREFIX, &read);

	ota_on_job_message(CLOUD_JOB_GET_ACCEPTED, result, &read);
}

/* A promotion of major.0.0+0 with this counter, listed as the next job. */
static void promotion_of(uint8_t major, const char *id, const char *status, uint32_t counter)
{
	static char json[1024];
	char hex[2 * GOLDEN_RECORD_SIZE + 1];
	struct golden_record record;
	uint8_t bytes[GOLDEN_RECORD_SIZE];

	memset(&record, 0, sizeof(record));
	record.pin.counter = counter;
	record.pin.size = 1000;
	record.pin.version.major = major;
	record.sig_len = 70;
	memset(record.sig, 0x5a, record.sig_len);
	golden_record_encode(&record, bytes);
	for (size_t i = 0; i < sizeof(bytes); i++) {
		(void)snprintf(hex + 2 * i, 3, "%02x", bytes[i]);
	}

	(void)snprintf(json, sizeof(json),
		       "{\"clientToken\":\"x\",\"timestamp\":1760137000,\"execution\":{\"jobId\":\"%s\","
		       "\"status\":\"%s\",\"queuedAt\":1760136000,\"versionNumber\":1,"
		       "\"executionNumber\":1,\"jobDocument\":{\"op\":\"golden_promote\",\"v\":1,"
		       "\"record\":\"%s\"}}}",
		       id, status, hex);
	reply_arrives(json);
}

/* A promotion of what the board runs. */
static void promotion_listed(const char *id, const char *status, uint32_t counter)
{
	promotion_of(0, id, status, counter);
}

/* An update to 9.0.0 listed as the next job. */
static void update_listed(const char *id)
{
	static char json[700];

	(void)snprintf(json, sizeof(json),
		       "{\"clientToken\":\"x\",\"timestamp\":1760137000,\"execution\":{\"jobId\":\"%s\","
		       "\"status\":\"QUEUED\",\"queuedAt\":1760136000,\"versionNumber\":1,"
		       "\"executionNumber\":1,\"jobDocument\":{\"op\":\"fw_update\",\"v\":1,\"fw\":{"
		       "\"version\":\"9.0.0\",\"size\":1000,\"sha256\":\""
		       "0000000000000000000000000000000000000000000000000000000000000000\",\"url\":\""
		       URL_PREFIX "x.bin\"}}}}",
		       id);
	reply_arrives(json);
}

/* No job pending: a cancelled promotion is no longer listed. */
static void nothing_listed(void)
{
	static const struct ota_job none;

	ota_on_job_message(CLOUD_JOB_GET_ACCEPTED, OTA_JOB_NONE, &none);
}

static void ticks(int seconds)
{
	for (int i = 0; i < seconds; i++) {
		ota_on_tick();
	}
}

static bool last_update_says(const char *text)
{
	return strstr(fake.last_update, text) != NULL;
}

/* The board takes gold-1, and answers it IN_PROGRESS. */
static void promotion_taken(void)
{
	a_board_on_the_cloud();
	promotion_listed("gold-1", "QUEUED", 1);
	CHECK(strcmp(fake.last_job, "gold-1") == 0);
	CHECK(last_update_says("\"status\":\"IN_PROGRESS\""));
}

/* ---- #345 ------------------------------------------------------------------------------------- */

static void test_a_promotion_cancelled_after_it_was_taken_is_not_sealed(void)
{
	promotion_taken();

	/* Nothing the bootloader would act on is written yet, and the answer says the board waits. */
	CHECK(!request_sector_holds_a_record());
	CHECK(fake.request_writes == 0);
	CHECK(last_update_says("\"step\":\"settling\""));
	CHECK(golden_promote_busy());

	/* The console revokes the release, which cancels the job with force: notify-next, and a listing. */
	ticks(5);
	nothing_listed();
	CHECK(fake.restarts == 0);

	/* The last look finds nothing: the promotion is withdrawn, and the board never restarts for it. */
	ticks(BEFORE_THE_LOOK);
	nothing_listed();
	ticks(120);
	CHECK(fake.restarts == 0);
	CHECK(fake.reboots == 0);
	CHECK(!request_sector_holds_a_record());
	CHECK(!golden_promote_busy());

	/* A restart for any other reason seals nothing either. */
	board_starts();
	CHECK(!request_sector_holds_a_record());
	CHECK(golden_record_parse(fake.info, GOLDEN_RECORD_SIZE, &(struct golden_record){ 0 }) == false);
}

static void test_a_restart_before_the_last_look_seals_nothing(void)
{
	promotion_taken();
	ticks(BEFORE_THE_LOOK);

	/* A power cut, or the watchdog: the cancellation that comes during it is not missed. */
	board_starts();
	CHECK(!request_sector_holds_a_record());
	CHECK(golden_record_parse(fake.info, GOLDEN_RECORD_SIZE, &(struct golden_record){ 0 }) == false);
	nothing_listed();
	ticks(120);
	CHECK(fake.restarts == 0);
	CHECK(!request_sector_holds_a_record());
}

static void test_a_promotion_still_in_progress_at_the_last_look_is_sealed(void)
{
	int asked;

	promotion_taken();

	/* A listing before the look, even one that names the job in progress, is not the look. */
	ticks(3);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(fake.request_writes == 0);
	asked = fake.next_requests;
	ticks(BEFORE_THE_LOOK - 3);
	CHECK(fake.next_requests == asked);
	CHECK(fake.restarts == 0);

	/* The last look: still in progress, so the record goes to the bootloader and the board restarts. */
	ticks(1);
	CHECK(fake.next_requests == asked + 1);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(request_sector_holds_a_record());
	CHECK(golden_promote_busy());

	/* The restart comes from the next tick that finds the board idle, not from the job's message. */
	CHECK(fake.restarts == 0);
	golden_promote_on_tick(false);
	CHECK(fake.restarts == 0);
	ticks(1);
	CHECK(fake.restarts == 1);
	CHECK(fake.restart_why == MFLT_REBOOT_UPDATE);

	/* At the start the bootloader seals it, and the job is answered. */
	board_starts();
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(last_update_says("\"status\":\"SUCCEEDED\""));
	CHECK(last_update_says("\"step\":\"sealed\""));
	CHECK(!golden_promote_busy());
	CHECK(fake.restarts == 1);
}

static void test_the_last_look_is_asked_again_until_it_is_answered(void)
{
	int asked;

	promotion_taken();

	/* Offline at the look: nothing is asked, nothing is written, and it is asked when it can be. */
	fake.cloud_up = false;
	ticks(3 * LOOK_SECONDS);
	CHECK(fake.restarts == 0);
	CHECK(fake.request_writes == 0);

	fake.cloud_up = true;
	asked = fake.next_requests;
	ticks(LOOK_SECONDS);
	CHECK(fake.next_requests == asked + 1);

	/* Asked, and no answer: asked again. */
	ticks(LOOK_SECONDS);
	CHECK(fake.next_requests == asked + 2);
	CHECK(fake.restarts == 0);
	CHECK(fake.request_writes == 0);

	nothing_listed();
	CHECK(!golden_promote_busy());
	CHECK(fake.restarts == 0);
}

static void test_a_bluetooth_session_puts_the_look_off(void)
{
	int asked;

	promotion_taken();
	asked = fake.next_requests;

	/* Not idle (golden_promote_on_tick(false), as ota.c says it in a Bluetooth session). */
	ticks(BEFORE_THE_LOOK - 1);
	golden_promote_on_tick(false);
	ticks(BEFORE_THE_LOOK);
	CHECK(fake.next_requests == asked);
	ticks(1);
	CHECK(fake.next_requests == asked + 1);

	/* A session that starts between the look and its answer: the answer does not count. */
	golden_promote_on_tick(false);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(fake.request_writes == 0);
	CHECK(fake.restarts == 0);
	CHECK(golden_promote_busy());
}

#if defined(CONFIG_APP_BT_OTA)
/*
 * A Bluetooth window, as bt_ota.c opens and closes it (ota_bt_enter(), ota_bt_leave()), 10 s after the
 * IN_PROGRESS answer: the look waits for it to close, nothing it or its close brings is the look, and the
 * look comes after LOOK_SECONDS idle from the close.
 */
static void test_a_bluetooth_window_holds_the_look_off(void)
{
	int asked;

	promotion_taken();
	asked = fake.next_requests;

	ticks(10);
	ota_bt_enter();
	ticks(3 * LOOK_SECONDS);
	CHECK(fake.next_requests == asked);
	CHECK(golden_promote_busy());

	/* A listing during the window, even of the job in progress, goes nowhere. */
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(fake.request_writes == 0);
	CHECK(fake.restarts == 0);

	/* The close asks for the next job; its answer came before the look, so it is not one. */
	ota_bt_leave();
	CHECK(fake.next_requests == asked + 1);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(fake.request_writes == 0);
	CHECK(golden_promote_busy());

	/* The look, LOOK_SECONDS idle after the close: cancelled meanwhile, so nothing is written. */
	ticks(BEFORE_THE_LOOK);
	CHECK(fake.next_requests == asked + 1);
	ticks(1);
	CHECK(fake.next_requests == asked + 2);
	nothing_listed();
	CHECK(!golden_promote_busy());
	ticks(120);
	CHECK(fake.restarts == 0);
	CHECK(fake.request_writes == 0);
	CHECK(!request_sector_holds_a_record());
}

/* A window that opens right after the hand-over: the restart waits for it to close, then comes. */
static void test_a_bluetooth_window_holds_the_restart(void)
{
	promotion_taken();
	ticks(LOOK_SECONDS);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(request_sector_holds_a_record());
	CHECK(fake.restarts == 0);

	ota_bt_enter();
	ticks(3 * LOOK_SECONDS);
	CHECK(fake.restarts == 0);

	/* The close's listing starts nothing and answers nothing: the record is handed over. */
	ota_bt_leave();
	fake.last_update[0] = '\0';
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(fake.last_update[0] == '\0');
	CHECK(fake.restarts == 0);
	ticks(1);
	CHECK(fake.restarts == 1);
	CHECK(fake.restart_why == MFLT_REBOOT_UPDATE);
	CHECK(request_sector_holds_a_record());
}
#endif

static void test_a_lost_in_progress_answer_is_given_again(void)
{
	promotion_taken();
	ticks(LOOK_SECONDS);

	/* Still queued at the look: the IN_PROGRESS answer did not get there. Answered again, and waited. */
	fake.last_update[0] = '\0';
	promotion_listed("gold-1", "QUEUED", 1);
	CHECK(last_update_says("\"status\":\"IN_PROGRESS\""));
	CHECK(fake.request_writes == 0);
	CHECK(fake.restarts == 0);
	CHECK(golden_promote_busy());

	ticks(LOOK_SECONDS);
	promotion_listed("gold-1", "IN_PROGRESS", 1);
	CHECK(request_sector_holds_a_record());
	ticks(1);
	CHECK(fake.restarts == 1);
}

static void test_a_new_promotion_at_the_last_look_is_taken_afresh(void)
{
	promotion_taken();
	ticks(LOOK_SECONDS);

	/* gold-1 was cancelled and gold-2 made: gold-2 gets its own wait and its own look. */
	promotion_listed("gold-2", "QUEUED", 2);
	CHECK(strcmp(fake.last_job, "gold-2") == 0);
	CHECK(last_update_says("\"status\":\"IN_PROGRESS\""));
	CHECK(fake.request_writes == 0);
	CHECK(fake.restarts == 0);
	CHECK(golden_promote_busy());
}

static void test_an_update_listed_at_the_last_look_goes_ahead(void)
{
	int updates;

	promotion_taken();

	/* Meanwhile an update is listed: it waits for the promotion. */
	update_listed("cranium-9");
	CHECK(strcmp(fake.last_job, "gold-1") == 0);

	/* At the look the update is listed and the promotion is not: the promotion is gone, the update starts. */
	ticks(LOOK_SECONDS);
	updates = fake.job_updates;
	update_listed("cranium-9");
	/* One answer, the update's own start: golden_promote.c answers nothing for a job that is not its own. */
	CHECK(fake.job_updates == updates + 1);
	CHECK(!golden_promote_busy());
	CHECK(fake.restarts == 0);
	CHECK(fake.request_writes == 0);
	CHECK(strcmp(fake.last_job, "cranium-9") == 0);
	CHECK(last_update_says("\"step\":\"downloading\""));
}

static void test_a_refused_promotion_is_answered_once(void)
{
	int updates;

	a_board_on_the_cloud();

	/* A record of an image the board does not run: refused at once, and only once. */
	promotion_of(1, "gold-x", "QUEUED", 1);
	CHECK(last_update_says("\"status\":\"REJECTED\""));
	CHECK(last_update_says("\"reason\":\"not_running\""));
	CHECK(!golden_promote_busy());
	CHECK(fake.request_writes == 0);
	updates = fake.job_updates;
	promotion_of(1, "gold-x", "QUEUED", 1);
	CHECK(fake.job_updates == updates);
}

int main(void)
{
	test_a_promotion_cancelled_after_it_was_taken_is_not_sealed();
	test_a_restart_before_the_last_look_seals_nothing();
	test_a_promotion_still_in_progress_at_the_last_look_is_sealed();
	test_the_last_look_is_asked_again_until_it_is_answered();
	test_a_bluetooth_session_puts_the_look_off();
#if defined(CONFIG_APP_BT_OTA)
	test_a_bluetooth_window_holds_the_look_off();
	test_a_bluetooth_window_holds_the_restart();
#endif
	test_a_lost_in_progress_answer_is_given_again();
	test_a_new_promotion_at_the_last_look_is_taken_afresh();
	test_an_update_listed_at_the_last_look_goes_ahead();
	test_a_refused_promotion_is_answered_once();

	printf("%d checks%s, %d failed\n", checks, IS_ENABLED(CONFIG_APP_BT_OTA) ? " (with Bluetooth)" : "",
	       failures);
	return failures == 0 ? 0 : 1;
}
