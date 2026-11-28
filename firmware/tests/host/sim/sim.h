/*
 * The board simulator: the nRF7002 DK's application, as far as it is portable C, on a simulated
 * board and a simulated cloud. docs/board-simulator.md says what is real and what is not.
 *
 * The parts:
 *   board_sim.c   the line protocol (JSON lines), the world's clock and the native main()
 *   sim_board.c   the firmware: the real ota.c, golden_promote.c, health.c, ui.c and version.c,
 *                 with what main.c does around them, and the kernel's few services
 *   sim_hal.c     flash slots, the bootloader (swap, trial, confirm, revert, golden), the external
 *                 flash, the downloader and PSA's SHA-256
 *   sim_cloud.c   AWS IoT jobs and the shadow for one thing, and the console's rules on top
 *   sim_image.c   test images with a real MCUboot header and TLVs, and SHA-256
 *
 * Everything runs on one thread. Time is simulated: it moves only when the driver says so.
 */

#ifndef SIM_H_
#define SIM_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "cJSON.h"
#include "version.h"

/* ---- time and output (board_sim.c) ---------------------------------------------------- */

/* Milliseconds since the simulator started. */
int64_t sim_now_ms(void);

/* One line of output: {"ev": ev, ...fields}. Takes fields, which may be NULL. */
void sim_emit(const char *ev, cJSON *fields);

/* Text that the board's UART sends, as it comes: buffered into whole lines. */
void sim_serial(const char *text, size_t length);

/* A line of the firmware's log, as a log event (sim_board.c). */
void sim_log(const char *module, const char *level, const char *format, ...)
	__attribute__((format(printf, 3, 4)));

/* ---- SHA-256 and test images (sim_image.c) ---------------------------------------------- */

#define SIM_SHA256_SIZE 32

struct sim_sha256 {
	uint32_t state[8];
	uint64_t length;
	uint8_t block[64];
	size_t used;
};

void sim_sha256_init(struct sim_sha256 *context);
void sim_sha256_update(struct sim_sha256 *context, const uint8_t *data, size_t length);
void sim_sha256_final(struct sim_sha256 *context, uint8_t digest[SIM_SHA256_SIZE]);
void sim_sha256(const uint8_t *data, size_t length, uint8_t digest[SIM_SHA256_SIZE]);

/* Both slots of the nRF7002 DK's layout 1 (pm_static), as ota.c's stubs size them. */
#define SIM_SLOT_SIZE   0xe4000
#define SIM_SECTOR_SIZE 0x1000
/* What MCUboot keeps at the end of a slot: an image may not reach into this last sector. */
#define SIM_IMAGE_MAX   (SIM_SLOT_SIZE - SIM_SECTOR_SIZE)

struct sim_image_spec {
	struct fw_version version;
	/* The 0xa1 and 0xa2 TLVs. legacy leaves both out, as images before 1.13.0 did. */
	char board[24];
	uint32_t layout;
	bool legacy;
	/* The code and data between the header and the TLVs: a pattern from the version. */
	uint32_t body_size;
	/* The hash TLV does not match: an image the bootloader refuses. */
	bool bad_hash;
};

/*
 * A signed image as imgtool lays it out: the 32-byte header, the body, the protected TLV area
 * (0x6908) with the board type and flash layout, and the TLV area (0x6907) with the SHA-256 (0x10)
 * and a signature TLV (0x22) that nothing checks. Returns its size, or 0 if it does not fit.
 * hash_tlv gets the SHA-256 of header, body and protected area, as MCUboot computes it.
 */
size_t sim_image_build(const struct sim_image_spec *spec, uint8_t *out, size_t max,
		       uint8_t hash_tlv[SIM_SHA256_SIZE]);

struct sim_image_info {
	struct fw_version version;
	/* Header, body and both TLV areas. */
	uint32_t total_size;
	/* The hash TLV, and whether it is what the bytes hash to. */
	uint8_t hash_tlv[SIM_SHA256_SIZE];
	bool hash_ok;
};

/* What the bootloader reads of an image in a slot. False if there is no image's header. */
bool sim_image_inspect(const uint8_t *slot, size_t slot_size, struct sim_image_info *info);

/* "1.2.3+4", for messages. */
const char *sim_version_text(const struct fw_version *version);

/* ---- flash, bootloader, downloader (sim_hal.c) -------------------------------------------- */

/*
 * The flash areas' IDs. The host stubs give every partition the ID 1; sim_board.c maps
 * PARTITION_ID(slot0_partition) and PARTITION_ID(slot1_partition) onto these.
 */
#define SIM_AREA_slot0_partition 1
#define SIM_AREA_slot1_partition 2

/* The marker that the simulated cloud signs golden records with, and the bootloader takes. */
#define SIM_GOLDEN_SIGNATURE "\x30\x06\x02\x01\x01\x02\x01\x01"
#define SIM_GOLDEN_SIGNATURE_LEN 8

/* A blank board: everything erased, nothing in the slots. */
void sim_hal_reset(void);

/* An image written into the primary slot over the debug port: no trailer, so confirmed. */
int sim_hal_flash_primary(const uint8_t *image, size_t length);

/* The next swap loses power after this many sectors (0: before the first). -1: none armed. */
void sim_hal_arm_swap_cut(int after_sectors);

enum sim_boot_result {
	SIM_BOOT_APP,
	/* The power went in the middle of a swap: the board stays off until power on. */
	SIM_BOOT_POWER_LOST,
	/* Nothing bootable in the primary slot and no golden image to restore. */
	SIM_BOOT_HALTED,
};

/* What MCUboot (and its golden image code) does at a reset, before the application starts. */
enum sim_boot_result sim_hal_boot(void);

/* The version in the primary slot's header: what runs. */
const struct fw_version *sim_hal_running(void);

/* Slots, trailers and the golden sectors, for the "state" command. */
cJSON *sim_hal_state(void);

/* The downloader: moves a download along by ms, and a lost link. */
void sim_hal_download_step(int ms);
void sim_hal_download_link_lost(void);
bool sim_hal_download_active(void);
/* Bytes per simulated second, 0 for the default. */
void sim_hal_download_rate(uint32_t bytes_per_second);

/* ---- what the HAL asks of the board (sim_board.c) -------------------------------------------- */

/* The Wi-Fi link is up: a download can go. */
bool sim_board_link_up(void);

/* ---- the cloud (sim_cloud.c) ---------------------------------------------------------------- */

/* The download URL's allowed prefix, as provisioning stores it on the board. A placeholder. */
#define SIM_URL_PREFIX  "https://firmware.sim.invalid/firmware/"
#define SIM_ENDPOINT    "iot.sim.invalid"

void sim_cloud_reset(void);

/* The board's MQTT session: up or down. Down drops what was on its way. */
void sim_cloud_set_connected(bool connected);

enum sim_cloud_message_kind {
	SIM_CLOUD_NOTIFY_NEXT,
	SIM_CLOUD_NEXT,
	SIM_CLOUD_ACK,
};

struct sim_cloud_message {
	enum sim_cloud_message_kind kind;
	/* SIM_CLOUD_NEXT: the payload of $next/get/accepted. */
	char payload[4096];
	/* SIM_CLOUD_ACK: the update's token, and the answer. */
	char token_kind;
	uint16_t token_sequence;
	bool accepted;
	bool permanent;
};

/* The next message for the board that is due at now_ms, if any. */
bool sim_cloud_take(int64_t now_ms, struct sim_cloud_message *message);

/* The board's report, merged into the shadow's reported state. Takes reported. */
void sim_cloud_shadow_report(cJSON *reported);

/* The image behind a download URL's path ("<sha256>.bin?..."), or NULL. */
const uint8_t *sim_cloud_image_for(const char *file, size_t *length);

/* A "cloud" command of the protocol: {"op": ...}. Returns the reply's fields, or NULL with *error. */
cJSON *sim_cloud_command(const cJSON *command, const char **error_class, char *error, size_t error_len);

#endif /* SIM_H_ */
