/*
 * The board under the firmware: both image slots as bytes, MCUboot's trailer and what it does at a
 * reset (a trial swap sector by sector, a revert, a swap that resumes after a power cut), the golden
 * image code in the bootloader, the external flash's two golden sectors, the downloader and PSA's
 * SHA-256. Only the bootloader's golden decision is the real code (golden_record.c); MCUboot itself
 * is modelled, from what its documentation guarantees. Signatures are not checked: see
 * docs/board-simulator.md.
 */

#include <errno.h>
#include <stdlib.h>
#include <string.h>

#include <net/fota_download.h>
#include <psa/crypto.h>
#include <zephyr/drivers/flash.h>
#include <zephyr/dfu/mcuboot.h>
#include <zephyr/storage/flash_map.h>

#include "golden_record.h"
#include "sim.h"

/* BOOT_MAGIC in MCUboot: the last 16 bytes of a slot that a swap has written to. */
static const uint8_t boot_magic[16] = { 0x77, 0xc2, 0x95, 0xf3, 0x60, 0xd2, 0xef, 0x7f,
					0x35, 0x52, 0x50, 0x0f, 0x2c, 0xb6, 0x79, 0x80 };

#define SECTORS (SIM_SLOT_SIZE / SIM_SECTOR_SIZE)
/* The trailer's sector is never swapped as data. */
#define DATA_SECTORS (SECTORS - 1)

enum swap_kind {
	SWAP_UPGRADE,
	SWAP_REVERT,
};

/* Everything here is flash: it survives a reset and a power cut. */
static struct {
	uint8_t slot[2][SIM_SLOT_SIZE];
	struct {
		bool magic;
		bool image_ok;
		bool copy_done;
	} primary;
	struct {
		/* boot_request_upgrade_multi() was called: swap at the next reset. */
		bool pending;
		bool permanent;
	} secondary;
	struct {
		bool active;
		enum swap_kind kind;
		bool permanent;
		uint32_t next;
		uint32_t total;
	} swap;
	/* The external flash: the request and info sectors past golden_partition. */
	uint8_t request[GOLDEN_EXT_SECTOR];
	uint8_t info[GOLDEN_EXT_SECTOR];
	/* golden_partition, as a copy of what was sealed, and the bootloader's counter floor. */
	bool golden_present;
	uint32_t golden_size;
	struct fw_version golden_version;
	uint32_t golden_floor;
} flash;

/* The golden image's bytes: a second copy of a slot. */
static uint8_t golden_image[SIM_SLOT_SIZE];

/* RAM and test controls, not flash. */
static int swap_cut_after = -1;
static struct fw_version running;

static struct {
	bool active;
	const uint8_t *image;
	size_t length;
	size_t at;
	/* An error to report after this many ms: a file that is not there. */
	int fail_in_ms;
	uint32_t rate;
	fota_download_callback_t callback;
} download;

static struct sim_sha256 hash;

static uint8_t *slot_of(uint8_t area_id)
{
	if (area_id == SIM_AREA_slot0_partition) {
		return flash.slot[0];
	}
	if (area_id == SIM_AREA_slot1_partition) {
		return flash.slot[1];
	}
	return NULL;
}

static void write_primary_trailer(void)
{
	uint8_t *end = flash.slot[0] + SIM_SLOT_SIZE - sizeof(boot_magic);

	if (flash.primary.magic) {
		memcpy(end, boot_magic, sizeof(boot_magic));
	} else {
		memset(end, 0xff, sizeof(boot_magic));
	}
}

void sim_hal_reset(void)
{
	memset(&flash, 0, sizeof(flash));
	memset(flash.slot, 0xff, sizeof(flash.slot));
	memset(flash.request, 0xff, sizeof(flash.request));
	memset(flash.info, 0xff, sizeof(flash.info));
	swap_cut_after = -1;
	memset(&download, 0, sizeof(download));
	memset(&running, 0, sizeof(running));
}

int sim_hal_flash_primary(const uint8_t *image, size_t length)
{
	if (length > SIM_IMAGE_MAX) {
		return -EFBIG;
	}
	memset(flash.slot[0], 0xff, SIM_SLOT_SIZE);
	memcpy(flash.slot[0], image, length);
	memset(&flash.primary, 0, sizeof(flash.primary));
	write_primary_trailer();
	return 0;
}

void sim_hal_arm_swap_cut(int after_sectors)
{
	swap_cut_after = after_sectors;
}

const struct fw_version *sim_hal_running(void)
{
	return &running;
}

static void bootloader_says(const char *action, cJSON *fields)
{
	if (fields == NULL) {
		fields = cJSON_CreateObject();
	}
	cJSON_AddStringToObject(fields, "action", action);
	sim_emit("bootloader", fields);
}

static uint32_t sectors_for(uint32_t bytes)
{
	return (bytes + SIM_SECTOR_SIZE - 1) / SIM_SECTOR_SIZE;
}

/* The swap, from where it is. False if the power went. */
static bool run_swap(void)
{
	static uint8_t sector[SIM_SECTOR_SIZE];
	int done_now = 0;

	while (flash.swap.next < flash.swap.total) {
		uint32_t at = flash.swap.next * SIM_SECTOR_SIZE;

		if (swap_cut_after >= 0 && done_now >= swap_cut_after) {
			cJSON *fields = cJSON_CreateObject();

			swap_cut_after = -1;
			cJSON_AddNumberToObject(fields, "sector", flash.swap.next);
			cJSON_AddNumberToObject(fields, "of", flash.swap.total);
			bootloader_says("power_lost", fields);
			return false;
		}

		memcpy(sector, flash.slot[0] + at, SIM_SECTOR_SIZE);
		memcpy(flash.slot[0] + at, flash.slot[1] + at, SIM_SECTOR_SIZE);
		memcpy(flash.slot[1] + at, sector, SIM_SECTOR_SIZE);
		flash.swap.next++;
		done_now++;
	}

	flash.swap.active = false;
	if (flash.swap.kind == SWAP_UPGRADE) {
		/* The new image on trial: it has to write image_ok itself, or it goes back. */
		flash.primary.magic = true;
		flash.primary.copy_done = true;
		flash.primary.image_ok = flash.swap.permanent;
	} else {
		/* MCUboot marks the image it went back to as confirmed. */
		flash.primary.magic = true;
		flash.primary.copy_done = true;
		flash.primary.image_ok = true;
	}
	flash.secondary.pending = false;
	flash.secondary.permanent = false;
	write_primary_trailer();
	bootloader_says(flash.swap.kind == SWAP_UPGRADE ? "swapped" : "reverted", NULL);
	return true;
}

static void start_swap(enum swap_kind kind, bool permanent)
{
	struct sim_image_info a, b;
	uint32_t largest = 0;

	if (sim_image_inspect(flash.slot[0], SIM_SLOT_SIZE, &a)) {
		largest = a.total_size;
	}
	if (sim_image_inspect(flash.slot[1], SIM_SLOT_SIZE, &b) && b.total_size > largest) {
		largest = b.total_size;
	}

	flash.swap.active = true;
	flash.swap.kind = kind;
	flash.swap.permanent = permanent;
	flash.swap.next = 0;
	flash.swap.total = sectors_for(largest);
	if (flash.swap.total > DATA_SECTORS) {
		flash.swap.total = DATA_SECTORS;
	}
}

/* What the image in the primary slot is, as the golden code in the bootloader sees it. */
static bool running_image(struct golden_running *out, struct sim_image_info *info)
{
	bool found = sim_image_inspect(flash.slot[0], SIM_SLOT_SIZE, info);

	memset(out, 0, sizeof(*out));
	out->valid = found && info->hash_ok;
	out->confirmed = !flash.primary.magic || flash.primary.image_ok;
	out->size = info->total_size;
	out->version.major = info->version.major;
	out->version.minor = info->version.minor;
	out->version.revision = info->version.revision;
	out->version.build = info->version.build;
	memcpy(out->sha256, info->hash_tlv, sizeof(out->sha256));
	return found;
}

static uint32_t read_word(const uint8_t *at)
{
	return (uint32_t)at[0] | (uint32_t)at[1] << 8 | (uint32_t)at[2] << 16 | (uint32_t)at[3] << 24;
}

static void write_word(uint8_t *at, uint32_t word)
{
	for (int i = 0; i < 4; i++) {
		at[i] &= (uint8_t)(word >> (8 * i));
	}
}

/* A promotion record in the request sector that has no answer yet: golden.c's request_pending(). */
static void golden_request(void)
{
	struct golden_record record;
	struct golden_running image;
	struct sim_image_info info;
	enum golden_status status;
	bool signature_ok;
	cJSON *fields;

	if (golden_erased(flash.request, GOLDEN_RECORD_SIZE) ||
	    read_word(flash.request + GOLDEN_STATUS_OFFSET) != 0xffffffffu) {
		return;
	}

	if (!golden_record_parse(flash.request, GOLDEN_RECORD_SIZE, &record)) {
		status = GOLDEN_STATUS_BAD_RECORD;
	} else {
		signature_ok = record.sig_len == SIM_GOLDEN_SIGNATURE_LEN &&
			       memcmp(record.sig, SIM_GOLDEN_SIGNATURE, SIM_GOLDEN_SIGNATURE_LEN) == 0;
		(void)running_image(&image, &info);
		/* The real decision, as the bootloader makes it. */
		status = golden_promote_decide(&record, signature_ok, flash.golden_floor, &image);
	}

	if (status == GOLDEN_STATUS_SEALED) {
		memcpy(golden_image, flash.slot[0], SIM_SLOT_SIZE);
		flash.golden_present = true;
		flash.golden_size = record.pin.size;
		flash.golden_version.major = record.pin.version.major;
		flash.golden_version.minor = record.pin.version.minor;
		flash.golden_version.revision = record.pin.version.revision;
		flash.golden_version.build = record.pin.version.build;
		flash.golden_floor = record.pin.counter;
		memset(flash.info, 0xff, sizeof(flash.info));
		memcpy(flash.info, flash.request, GOLDEN_RECORD_SIZE);
	}
	write_word(flash.request + GOLDEN_STATUS_OFFSET, golden_status_word(status));

	fields = cJSON_CreateObject();
	cJSON_AddStringToObject(fields, "status", golden_status_name(status));
	if (status == GOLDEN_STATUS_SEALED) {
		cJSON_AddStringToObject(fields, "version", sim_version_text(&flash.golden_version));
		cJSON_AddNumberToObject(fields, "counter", flash.golden_floor);
	}
	bootloader_says("golden", fields);
}

enum sim_boot_result sim_hal_boot(void)
{
	struct sim_image_info info;
	bool swapped = false;

	if (flash.swap.active) {
		cJSON *fields = cJSON_CreateObject();

		cJSON_AddNumberToObject(fields, "sector", flash.swap.next);
		cJSON_AddNumberToObject(fields, "of", flash.swap.total);
		bootloader_says("resume_swap", fields);
		if (!run_swap()) {
			return SIM_BOOT_POWER_LOST;
		}
		swapped = true;
	} else if (flash.primary.magic && flash.primary.copy_done && !flash.primary.image_ok) {
		/* Booted on trial before and never confirmed: go back. */
		bootloader_says("revert", NULL);
		start_swap(SWAP_REVERT, false);
		if (!run_swap()) {
			return SIM_BOOT_POWER_LOST;
		}
		swapped = true;
	} else if (flash.secondary.pending) {
		if (!sim_image_inspect(flash.slot[1], SIM_SLOT_SIZE, &info) || !info.hash_ok) {
			/* MCUboot will not swap in an image that does not verify. */
			bootloader_says("refused", NULL);
			flash.secondary.pending = false;
		} else {
			cJSON *fields = cJSON_CreateObject();

			cJSON_AddStringToObject(fields, "version", sim_version_text(&info.version));
			bootloader_says("swap", fields);
			start_swap(SWAP_UPGRADE, flash.secondary.permanent);
			if (!run_swap()) {
				return SIM_BOOT_POWER_LOST;
			}
			swapped = true;
		}
	}

	if (!swapped) {
		golden_request();
	}

	if (!sim_image_inspect(flash.slot[0], SIM_SLOT_SIZE, &info) || !info.hash_ok) {
		if (!flash.golden_present) {
			bootloader_says("halted", NULL);
			return SIM_BOOT_HALTED;
		}
		/* The golden image's restore: a plain copy, so no trailer. */
		memcpy(flash.slot[0], golden_image, SIM_SLOT_SIZE);
		memset(&flash.primary, 0, sizeof(flash.primary));
		write_primary_trailer();
		bootloader_says("golden_restore", NULL);
		(void)sim_image_inspect(flash.slot[0], SIM_SLOT_SIZE, &info);
	}

	running = info.version;
	return SIM_BOOT_APP;
}

cJSON *sim_hal_state(void)
{
	cJSON *state = cJSON_CreateObject();
	cJSON *primary = cJSON_AddObjectToObject(state, "primary");
	cJSON *secondary = cJSON_AddObjectToObject(state, "secondary");
	cJSON *golden = cJSON_AddObjectToObject(state, "golden");
	struct sim_image_info info;
	struct golden_record record;

	if (sim_image_inspect(flash.slot[0], SIM_SLOT_SIZE, &info)) {
		cJSON_AddStringToObject(primary, "version", sim_version_text(&info.version));
		cJSON_AddBoolToObject(primary, "hash_ok", info.hash_ok);
	} else {
		cJSON_AddNullToObject(primary, "version");
	}
	cJSON_AddBoolToObject(primary, "trailer", flash.primary.magic);
	cJSON_AddBoolToObject(primary, "image_ok", flash.primary.image_ok);
	cJSON_AddBoolToObject(primary, "copy_done", flash.primary.copy_done);

	if (sim_image_inspect(flash.slot[1], SIM_SLOT_SIZE, &info)) {
		cJSON_AddStringToObject(secondary, "version", sim_version_text(&info.version));
		cJSON_AddBoolToObject(secondary, "hash_ok", info.hash_ok);
	} else {
		cJSON_AddNullToObject(secondary, "version");
	}
	cJSON_AddBoolToObject(secondary, "pending", flash.secondary.pending);

	if (flash.swap.active) {
		cJSON *swap = cJSON_AddObjectToObject(state, "swap");

		cJSON_AddStringToObject(swap, "kind", flash.swap.kind == SWAP_UPGRADE ? "upgrade" : "revert");
		cJSON_AddNumberToObject(swap, "sector", flash.swap.next);
		cJSON_AddNumberToObject(swap, "of", flash.swap.total);
	}

	if (flash.golden_present) {
		cJSON_AddStringToObject(golden, "version", sim_version_text(&flash.golden_version));
	} else {
		cJSON_AddNullToObject(golden, "version");
	}
	cJSON_AddNumberToObject(golden, "floor", flash.golden_floor);
	if (golden_record_parse(flash.request, GOLDEN_RECORD_SIZE, &record)) {
		cJSON_AddStringToObject(golden, "request",
					golden_status_name(golden_status_from_word(
						read_word(flash.request + GOLDEN_STATUS_OFFSET))));
	} else {
		cJSON_AddNullToObject(golden, "request");
	}
	return state;
}

/* ---- the bootloader's API, as the application calls it ---------------------------------------- */

int boot_read_bank_header(uint8_t area_id, struct mcuboot_img_header *header, size_t header_size)
{
	const uint8_t *slot = slot_of(area_id);

	if (slot == NULL || header_size < sizeof(*header)) {
		return -EINVAL;
	}
	/* MCUboot's IMAGE_MAGIC. */
	if (read_word(slot) != 0x96f3b83du) {
		return -ENOENT;
	}
	memset(header, 0, sizeof(*header));
	header->mcuboot_version = 1;
	header->h.v1.image_size = read_word(slot + 12);
	header->h.v1.sem_ver.major = slot[20];
	header->h.v1.sem_ver.minor = slot[21];
	header->h.v1.sem_ver.revision = (uint16_t)(slot[22] | slot[23] << 8);
	header->h.v1.sem_ver.build_num = read_word(slot + 24);
	return 0;
}

int mcuboot_swap_type_multi(int image_index)
{
	if (image_index != 0) {
		return BOOT_SWAP_TYPE_NONE;
	}
	if (flash.primary.magic && flash.primary.copy_done && !flash.primary.image_ok) {
		return BOOT_SWAP_TYPE_REVERT;
	}
	if (flash.secondary.pending) {
		return flash.secondary.permanent ? BOOT_SWAP_TYPE_PERM : BOOT_SWAP_TYPE_TEST;
	}
	return BOOT_SWAP_TYPE_NONE;
}

int boot_request_upgrade_multi(int image_index, int permanent)
{
	if (image_index != 0) {
		return -EINVAL;
	}
	flash.secondary.pending = true;
	flash.secondary.permanent = permanent != 0;
	return 0;
}

int boot_erase_img_bank(uint8_t area_id)
{
	uint8_t *slot = slot_of(area_id);

	if (slot == NULL) {
		return -EINVAL;
	}
	if (slot == flash.slot[1]) {
		memset(slot, 0xff, SIM_SLOT_SIZE);
		flash.secondary.pending = false;
	} else {
		memset(slot, 0xff, SIM_SLOT_SIZE);
		memset(&flash.primary, 0, sizeof(flash.primary));
	}
	return 0;
}

int boot_write_img_confirmed(void)
{
	/* With no trailer, MCUboot counts the image as confirmed already and writes nothing. */
	if (flash.primary.magic) {
		flash.primary.image_ok = true;
	}
	return 0;
}

bool boot_is_img_confirmed(void)
{
	return !flash.primary.magic || flash.primary.image_ok;
}

/* ---- the flash map --------------------------------------------------------------------------- */

static const struct flash_area areas[2] = {
	{ .fa_id = SIM_AREA_slot0_partition, .fa_size = SIM_SLOT_SIZE },
	{ .fa_id = SIM_AREA_slot1_partition, .fa_size = SIM_SLOT_SIZE },
};

int flash_area_open(uint8_t id, const struct flash_area **area)
{
	if (slot_of(id) == NULL) {
		return -ENOENT;
	}
	*area = &areas[id == SIM_AREA_slot0_partition ? 0 : 1];
	return 0;
}

int flash_area_read(const struct flash_area *area, long offset, void *data, size_t length)
{
	const uint8_t *slot = slot_of(area->fa_id);

	if (slot == NULL || offset < 0 || (size_t)offset + length > area->fa_size) {
		return -EINVAL;
	}
	memcpy(data, slot + offset, length);
	return 0;
}

void flash_area_close(const struct flash_area *area)
{
	(void)area;
}

/* ---- the external flash's golden sectors ------------------------------------------------------- */

static uint8_t *ext_at(off_t offset, size_t length)
{
	if (offset >= GOLDEN_REQUEST_OFFSET &&
	    (size_t)(offset - GOLDEN_REQUEST_OFFSET) + length <= GOLDEN_EXT_SECTOR) {
		return flash.request + (offset - GOLDEN_REQUEST_OFFSET);
	}
	if (offset >= GOLDEN_INFO_OFFSET &&
	    (size_t)(offset - GOLDEN_INFO_OFFSET) + length <= GOLDEN_EXT_SECTOR) {
		return flash.info + (offset - GOLDEN_INFO_OFFSET);
	}
	return NULL;
}

int flash_read(const struct device *dev, off_t offset, void *data, size_t len)
{
	const uint8_t *at = ext_at(offset, len);

	(void)dev;
	if (at == NULL) {
		return -EINVAL;
	}
	memcpy(data, at, len);
	return 0;
}

int flash_write(const struct device *dev, off_t offset, const void *data, size_t len)
{
	uint8_t *at = ext_at(offset, len);
	const uint8_t *bytes = data;

	(void)dev;
	if (at == NULL) {
		return -EINVAL;
	}
	/* NOR flash: a write only clears bits. */
	for (size_t i = 0; i < len; i++) {
		at[i] &= bytes[i];
	}
	return 0;
}

int flash_erase(const struct device *dev, off_t offset, size_t size)
{
	uint8_t *at = ext_at(offset, size);

	(void)dev;
	if (at == NULL || size != GOLDEN_EXT_SECTOR) {
		return -EINVAL;
	}
	memset(at, 0xff, size);
	return 0;
}

/* ---- the downloader --------------------------------------------------------------------------- */

#define DEFAULT_RATE   (64 * 1024)
#define DOWNLOAD_HOST  "https://firmware.sim.invalid"

int fota_download_init(fota_download_callback_t callback)
{
	download.callback = callback;
	return 0;
}

int fota_download_start(const char *host, const char *file, int sec_tag, uint8_t pdn_id,
			size_t fragment_size)
{
	(void)sec_tag;
	(void)pdn_id;
	(void)fragment_size;

	if (download.active || download.fail_in_ms > 0) {
		return -EALREADY;
	}
	if (!sim_board_link_up()) {
		return -ENETUNREACH;
	}

	download.at = 0;
	download.image = NULL;
	if (strcmp(host, DOWNLOAD_HOST) == 0) {
		download.image = sim_cloud_image_for(file, &download.length);
	}
	if (download.image == NULL) {
		/* A 404 from the server, a moment later. */
		download.fail_in_ms = 200;
		return 0;
	}

	/* The download library erases the slot as it goes; erased first here. */
	memset(flash.slot[1], 0xff, SIM_SLOT_SIZE);
	flash.secondary.pending = false;
	download.active = true;
	return 0;
}

int fota_download_cancel(void)
{
	const struct fota_download_evt event = { .id = FOTA_DOWNLOAD_EVT_CANCELLED };

	if (!download.active) {
		return -EINVAL;
	}
	download.active = false;
	if (download.callback != NULL) {
		download.callback(&event);
	}
	return 0;
}

void sim_hal_download_rate(uint32_t bytes_per_second)
{
	download.rate = bytes_per_second;
}

bool sim_hal_download_active(void)
{
	return download.active;
}

static void download_event(enum fota_download_evt_id id, int progress, int cause)
{
	const struct fota_download_evt event = { .id = id, .progress = progress, .cause = cause };

	if (download.callback != NULL) {
		download.callback(&event);
	}
}

void sim_hal_download_step(int ms)
{
	size_t step;

	if (download.fail_in_ms > 0) {
		download.fail_in_ms -= ms;
		if (download.fail_in_ms <= 0) {
			download.fail_in_ms = 0;
			download_event(FOTA_DOWNLOAD_EVT_ERROR, 0, 1);
		}
		return;
	}
	if (!download.active) {
		return;
	}

	step = (size_t)(download.rate != 0 ? download.rate : DEFAULT_RATE) * (size_t)ms / 1000;
	if (step == 0) {
		step = 1;
	}
	if (step > download.length - download.at) {
		step = download.length - download.at;
	}
	memcpy(flash.slot[1] + download.at, download.image + download.at, step);
	download.at += step;

	if (download.at < download.length) {
		download_event(FOTA_DOWNLOAD_EVT_PROGRESS, (int)(download.at * 100 / download.length), 0);
		return;
	}
	download.active = false;
	download_event(FOTA_DOWNLOAD_EVT_PROGRESS, 100, 0);
	download_event(FOTA_DOWNLOAD_EVT_FINISHED, 100, 0);
}

void sim_hal_download_link_lost(void)
{
	if (download.active) {
		download.active = false;
		/* FOTA_DOWNLOAD_ERROR_CAUSE_DOWNLOAD_FAILED. */
		download_event(FOTA_DOWNLOAD_EVT_ERROR, 0, 1);
	}
}

/* ---- PSA: the SHA-256 that verify_download() asks for ------------------------------------------- */

psa_status_t psa_crypto_init(void)
{
	return PSA_SUCCESS;
}

psa_status_t psa_hash_setup(psa_hash_operation_t *operation, int algorithm)
{
	if (algorithm != PSA_ALG_SHA_256) {
		return -1;
	}
	*operation = 1;
	sim_sha256_init(&hash);
	return PSA_SUCCESS;
}

psa_status_t psa_hash_update(psa_hash_operation_t *operation, const uint8_t *data, size_t length)
{
	if (*operation != 1) {
		return -1;
	}
	sim_sha256_update(&hash, data, length);
	return PSA_SUCCESS;
}

psa_status_t psa_hash_finish(psa_hash_operation_t *operation, uint8_t *digest, size_t size,
			     size_t *length)
{
	if (*operation != 1 || size < SIM_SHA256_SIZE) {
		return -1;
	}
	sim_sha256_final(&hash, digest);
	*length = SIM_SHA256_SIZE;
	*operation = 0;
	return PSA_SUCCESS;
}

psa_status_t psa_hash_abort(psa_hash_operation_t *operation)
{
	*operation = 0;
	return PSA_SUCCESS;
}
