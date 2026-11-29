/*
 * The simulated board's Raspberry Pi link (docs/pi-link.md), for a firmware that has it (#58 and the
 * pull requests on it: `make sim SIM_SRC=<root>` builds it in). The real src/pi/pi_link.c, included here as
 * sim_board.c includes its modules, on the nRF5340's SPIS peripheral as sim_spi below: what
 * pi_link.c arms is what the board clocks out in the next transfer, and what a stand-in Pi clocks in
 * is handed to pi_link.c's callback and work, as the driver and the work queue hand it on a board.
 * pi_rx.c and pi_frame.c take the frames as they are.
 *
 * With Raspberry Pi delta updates (CONFIG_APP_PI_DELTA), the same link answers the Pi's requests
 * through the real pi_dlink.c, from the SD card of the real pi_card.c on a card in memory, which a
 * restart and a power cut keep. The jobs (pi_delta_ota.c: the cloud's jobs, the downloads) are not
 * simulated yet: the stand-in for pi_delta_ota.h below opens the card and serves it to the link, and
 * takes no job. In their place, a scenario puts a card written from a computer in the slot
 * (load_card: tools/pi_image.py card, so INFO, MANIFEST, CHANGED and READ serve its image), or, from
 * 1.20.2, has the real pi_os.c bring a Pi OS update's file onto the card from a file on the host and
 * offers it as the job would (os_file: FILE_INFO, FILE_READ, RESULT and OS_STATUS, and what the job
 * would make of them). docs/board-simulator.md, "The Pi link".
 */

#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>

#include "sim.h"
#include "sim_pi.h"

#if defined(SIM_PI)

/* ---- what pi_link.c asks of Zephyr, beyond the host stubs ----------------------------------------- */

#undef LOG_ERR
#undef LOG_WRN
#undef LOG_INF
#undef LOG_DBG
#define LOG_ERR(...) sim_log("pi_link", "err", __VA_ARGS__)
#define LOG_WRN(...) sim_log("pi_link", "wrn", __VA_ARGS__)
#define LOG_INF(...) sim_log("pi_link", "inf", __VA_ARGS__)
#define LOG_DBG(...) do { } while (0)

/* The board's devicetree, as far as the Pi link reads it: spi3 is an SPIS (DT_NODELABEL() is the host
 * stubs' 0), READY a pin.
 */
#define DT_PATH(...)                        SIM_PI_READY_PIN
#define DT_NODE_HAS_COMPAT(node, compat)    1
/* The host GPIO stub keeps each file's pins by number: in this file, 3 is READY. */
#define SIM_PI_READY_PIN                    3

#include <zephyr/drivers/gpio.h>
#include <zephyr/drivers/spi.h>

/* A mutex: one thread here. */
struct k_mutex {
	int unused;
};
#define K_MUTEX_DEFINE(name) struct k_mutex name
#define k_mutex_lock(mutex, timeout) ((void)(mutex), (void)(timeout), 0)
#define k_mutex_unlock(mutex) ((void)(mutex), 0)

/* The link's delayed work: run at the end of the transfer that scheduled it, or at the next step. */
struct k_work_delayable {
	struct k_work work;
	bool pending;
};
#define K_WORK_DELAYABLE_DEFINE(name, handler) struct k_work_delayable name = { { handler }, false }
static int sim_reschedule(struct k_work_delayable *work)
{
	work->pending = true;
	return 0;
}
#define k_work_reschedule(work, delay) ((void)(delay), sim_reschedule(work))
#define k_work_reschedule_for_queue(queue, work, delay) ((void)(queue), (void)(delay), sim_reschedule(work))

/* The link's own work queue, in a Pi delta build: its thread is this one. */
struct sim_work_q {
	struct k_thread thread;
};
#define k_work_q sim_work_q
#define k_work_queue_start(queue, stack, size, priority, config)                                  \
	((void)(queue), (void)(stack), (void)(size), (void)(priority), (void)(config))
#define k_thread_name_set(thread, name) ((void)(thread), (void)(name), 0)
#ifndef K_THREAD_STACK_SIZEOF
#define K_THREAD_STACK_SIZEOF(stack) sizeof(stack)
#endif

typedef void *atomic_ptr_t;
#define ATOMIC_PTR_INIT(value) (value)
#define atomic_ptr_get(target) (*(target))
#define atomic_ptr_set(target, value) ((void)(*(target) = (value)))

/* ---- the SPIS peripheral --------------------------------------------------------------------------- */

static struct {
	bool armed;
	const uint8_t *tx;
	size_t tx_len;
	uint8_t *rx;
	size_t rx_len;
	spi_callback_t callback;
	void *userdata;
	uint32_t transfers;
} spis_state;

int spi_transceive_cb(const struct device *dev, const struct spi_config *config,
		      const struct spi_buf_set *tx_bufs, const struct spi_buf_set *rx_bufs,
		      spi_callback_t callback, void *userdata)
{
	(void)dev;
	(void)config;
	if (spis_state.armed) {
		return -EBUSY;
	}
	spis_state.tx = tx_bufs->buffers[0].buf;
	spis_state.tx_len = tx_bufs->buffers[0].len;
	spis_state.rx = rx_bufs->buffers[0].buf;
	spis_state.rx_len = rx_bufs->buffers[0].len;
	spis_state.callback = callback;
	spis_state.userdata = userdata;
	spis_state.armed = true;
	return 0;
}

/* ---- the real pi_link.c ------------------------------------------------------------------------------ */

#include "pi_link.c"

#if defined(CONFIG_APP_PI_DELTA)
#include "pi_card.h"
#include "pi_delta_ota.h"

/* ---- the SD card: sectors in memory, as many as a 16 GB card has, only those written kept -------- */

#define SIM_CARD_SECTORS (16ULL * 1000 * 1000 * 1000 / PI_SECTOR_SIZE)
#define SIM_CARD_KEPT    8192

static struct {
	bool present;
	size_t used;
	uint64_t lba[SIM_CARD_KEPT];
	uint8_t (*data)[PI_SECTOR_SIZE];
} disk = { .present = true };

static int find_sector(uint64_t lba, bool add)
{
	for (size_t i = 0; i < disk.used; i++) {
		if (disk.lba[i] == lba) {
			return (int)i;
		}
	}
	if (!add || disk.used == SIM_CARD_KEPT) {
		return -1;
	}
	if (disk.data == NULL) {
		disk.data = calloc(SIM_CARD_KEPT, PI_SECTOR_SIZE);
		if (disk.data == NULL) {
			return -1;
		}
	}
	disk.lba[disk.used] = lba;
	memset(disk.data[disk.used], 0, PI_SECTOR_SIZE);
	return (int)disk.used++;
}

static int disk_read(void *ctx, uint64_t lba, uint8_t *buf, uint32_t count)
{
	(void)ctx;
	if (!disk.present) {
		return -ENODEV;
	}
	for (uint32_t i = 0; i < count; i++) {
		int at = find_sector(lba + i, false);

		if (at < 0) {
			memset(buf + (size_t)i * PI_SECTOR_SIZE, 0, PI_SECTOR_SIZE);
		} else {
			memcpy(buf + (size_t)i * PI_SECTOR_SIZE, disk.data[at], PI_SECTOR_SIZE);
		}
	}
	return 0;
}

static int disk_write(void *ctx, uint64_t lba, const uint8_t *buf, uint32_t count)
{
	(void)ctx;
	if (!disk.present) {
		return -ENODEV;
	}
	for (uint32_t i = 0; i < count; i++) {
		int at = find_sector(lba + i, true);

		if (at < 0) {
			return -ENOSPC;
		}
		memcpy(disk.data[at], buf + (size_t)i * PI_SECTOR_SIZE, PI_SECTOR_SIZE);
	}
	return 0;
}

static int disk_open(void *ctx, uint64_t *sectors)
{
	(void)ctx;
	if (!disk.present) {
		return -ENODEV;
	}
	*sectors = SIM_CARD_SECTORS;
	return 0;
}

static bool disk_present(void *ctx)
{
	(void)ctx;
	return disk.present;
}

static const struct pi_disk_ops disk_ops = {
	.read = disk_read,
	.write = disk_write,
	.open = disk_open,
	.present = disk_present,
};

/* ---- pi_delta_ota.h: the card served to the link, and no update jobs yet ------------------------------ */

static struct pi_card card;

int pi_delta_ota_init(void)
{
	enum pi_err err;

	pi_card_init(&card, &disk_ops, NULL);
	err = pi_card_open(&card, CONFIG_APP_PI_DELTA_MAX_BLOCKS);
	if (err != PI_OK) {
		LOG_WRN("The SD card could not be opened: %d", (int)err);
	}
	pi_link_serve_card(&card);
	return 0;
}

void pi_delta_ota_on_job(const struct ota_job *job)
{
	(void)job;
	LOG_WRN("A Pi update job: not simulated yet");
}

bool pi_delta_ota_busy(void)
{
	return false;
}

void pi_delta_ota_withdrawn(void)
{
}

void pi_delta_ota_on_tick(void)
{
}

int pi_delta_ota_report(char *buf, size_t len)
{
	(void)buf;
	(void)len;
	return 0;
}

/*
 * A card written from a computer (tools/pi_image.py card, docs/pi-delta-update.md, "The SD card"):
 * its sectors take the place of the card's, the empty ones left out. The board reads it as it reads
 * any card, at its next start (pi_delta_ota_init() above), so a scenario resets the board after it.
 */
static int load_card(const char *path, char *error, size_t error_len)
{
	uint8_t sector[PI_SECTOR_SIZE];
	FILE *file = fopen(path, "rb");
	uint64_t lba = 0;
	size_t got;
	int err = 0;

	if (file == NULL) {
		(void)snprintf(error, error_len, "cannot read \"%.200s\"", path);
		return -ENOENT;
	}
	sim_pi_reset();
	while (err == 0 && (got = fread(sector, 1, sizeof(sector), file)) > 0) {
		bool empty = true;

		memset(sector + got, 0, sizeof(sector) - got);
		for (size_t i = 0; i < sizeof(sector) && empty; i++) {
			empty = sector[i] == 0;
		}
		if (lba >= SIM_CARD_SECTORS) {
			(void)snprintf(error, error_len, "larger than the simulated card's 16 GB");
			err = -EFBIG;
		} else if (!empty && disk_write(NULL, lba, sector, 1) != 0) {
			(void)snprintf(error, error_len, "more than %d sectors that are not empty", SIM_CARD_KEPT);
			err = -ENOSPC;
		}
		lba++;
	}
	(void)fclose(file);
	if (err != 0) {
		sim_pi_reset();
	}
	return err;
}

#if defined(PI_DLINK_OS_STATUS_SIZE)
#include "pi_os.h"

/*
 * From 1.20.2, a Pi OS update's file: brought onto the card by the real pi_os.c from a file on the
 * host, in place of the download (the jobs are phase 3.4), with pi_delta_ota.c's settings, then
 * offered to the Pi as pi_delta_ota.c's offer() does. What the job would make of it (pi_os_watch())
 * is in the state until a restart, which loses the offer as on a board: the file is then held.
 */
static const struct pi_os_config os_config = {
	.default_max_blocks = CONFIG_APP_PI_DELTA_MAX_BLOCKS,
	.save_every = 64,
	.attempts = 2,
};

static struct {
	bool staged;
	struct pi_os_job job;
	uint32_t generation;
} os_offer;

struct host_file {
	const uint8_t *data;
	uint64_t size;
};

/* pi_fetch's get, on the file: pieces of 2 KiB to the sink, as the downloader hands them on. */
static int host_file_get(void *ctx, uint64_t offset, uint64_t len, pi_sink_fn sink, void *sink_ctx)
{
	const struct host_file *file = ctx;

	if (len == 0 || offset > file->size || len > file->size - offset) {
		return -EINVAL;
	}
	while (len > 0) {
		size_t piece = (size_t)MIN(len, 2048u);
		int taken = sink(sink_ctx, file->data + offset, piece);

		if (taken < 0) {
			return -EIO;
		}
		if (taken == 1) {
			return 0;
		}
		offset += piece;
		len -= piece;
	}
	return 0;
}

static int hex_value(char c);

static bool hex_bytes(const char *hex, uint8_t *out, size_t size)
{
	if (strlen(hex) != 2 * size) {
		return false;
	}
	for (size_t i = 0; i < size; i++) {
		int high = hex_value(hex[2 * i]);
		int low = hex_value(hex[2 * i + 1]);

		if (high < 0 || low < 0) {
			return false;
		}
		out[i] = (uint8_t)(high << 4 | low);
	}
	return true;
}

static cJSON *os_file(const cJSON *command, char *error, size_t error_len)
{
	const char *path = cJSON_GetStringValue(cJSON_GetObjectItem(command, "path"));
	const char *version = cJSON_GetStringValue(cJSON_GetObjectItem(command, "version"));
	const char *from = cJSON_GetStringValue(cJSON_GetObjectItem(command, "from"));
	const char *sha256 = cJSON_GetStringValue(cJSON_GetObjectItem(command, "sha256"));
	const cJSON *tag = cJSON_GetObjectItem(command, "job");
	const cJSON *offer = cJSON_GetObjectItem(command, "offer");
	static uint8_t io[PI_SECTOR_SIZE];
	struct pi_fetch fetch = { .get = host_file_get };
	struct host_file host = { 0 };
	struct pi_os_job job;
	struct pi_os os;
	uint8_t *data;
	FILE *file;
	long size = 0;
	enum pi_err err;
	cJSON *fields;

	from = from != NULL ? from : "";
	memset(&job, 0, sizeof(job));
	if (path == NULL || version == NULL || sha256 == NULL || strlen(version) > PI_VERSION_MAX ||
	    strlen(from) > PI_VERSION_MAX || !hex_bytes(sha256, job.sha256, sizeof(job.sha256)) ||
	    (tag != NULL && (!cJSON_IsNumber(tag) || tag->valuedouble < 0 || tag->valuedouble > UINT32_MAX)) ||
	    (offer != NULL && !cJSON_IsBool(offer))) {
		(void)snprintf(error, error_len, "\"path\", \"version\" and \"sha256\" (hex), and maybe "
			       "\"from\", \"job\" (a number) and \"offer\" (true or false)");
		return NULL;
	}
	(void)strcpy(job.version, version);
	(void)strcpy(job.from, from);
	job.tag = tag != NULL ? (uint32_t)tag->valuedouble : 1;

	file = fopen(path, "rb");
	if (file == NULL || fseek(file, 0, SEEK_END) != 0 || (size = ftell(file)) <= 0 ||
	    (uint64_t)size > UINT32_MAX || fseek(file, 0, SEEK_SET) != 0) {
		if (file != NULL) {
			(void)fclose(file);
		}
		(void)snprintf(error, error_len, "cannot read \"%.200s\", or it is empty", path);
		return NULL;
	}
	data = malloc((size_t)size);
	if (data == NULL || fread(data, 1, (size_t)size, file) != (size_t)size) {
		(void)fclose(file);
		free(data);
		(void)snprintf(error, error_len, "cannot read \"%.200s\"", path);
		return NULL;
	}
	(void)fclose(file);
	job.size = (uint32_t)size;
	host.data = data;
	host.size = (uint64_t)size;
	fetch.ctx = &host;

	pi_os_init(&os, &card, &os_config, &fetch, io, NULL);
	err = pi_os_run(&os, &job);
	free(data);

	os_offer.staged = false;
	if (err == PI_OK && (offer == NULL || cJSON_IsTrue(offer))) {
		/* pi_delta_ota.c's offer(). */
		pi_card_lock(&card);
		if (card.open && card.file.state == PI_FILE_READY && card.file.generation == os.generation) {
			card.file.offered = true;
		}
		pi_card_unlock(&card);
		os_offer.staged = true;
		os_offer.job = job;
		os_offer.generation = os.generation;
	}
	fields = cJSON_CreateObject();
	cJSON_AddStringToObject(fields, "result", pi_err_reason(err));
	cJSON_AddNumberToObject(fields, "generation", os.generation);
	cJSON_AddItemToObject(fields, "pi", sim_pi_state(true));
	return fields;
}

static const char *file_state_name(uint8_t state)
{
	switch (state) {
	case PI_FILE_NONE:
		return "none";
	case PI_FILE_DOWNLOADING:
		return "downloading";
	case PI_FILE_READY:
		return "ready";
	default:
		return "unknown";
	}
}

/* pi_os_watch()'s answer by name: what the job would do next. */
static const char *watch_name(enum pi_os_watch watch)
{
	static const char *const names[] = {
		[PI_OS_WAIT_CARD] = "wait_card", [PI_OS_LOST] = "lost",         [PI_OS_OFFERED] = "offered",
		[PI_OS_FETCHED] = "fetched",     [PI_OS_ON_TRIAL] = "on_trial", [PI_OS_SUCCEEDED] = "succeeded",
		[PI_OS_FAILED] = "failed",
	};

	return (size_t)watch < sizeof(names) / sizeof(names[0]) ? names[watch] : "unknown";
}

/* The file area as the board keeps it (card.file), and, while a job offers it, what it would do. */
static void add_file_state(cJSON *state)
{
	cJSON *file = cJSON_AddObjectToObject(state, "file");

	pi_card_lock(&card);
	cJSON_AddStringToObject(file, "state", file_state_name(card.file.state));
	cJSON_AddNumberToObject(file, "generation", card.file.generation);
	cJSON_AddNumberToObject(file, "size", card.file.size);
	cJSON_AddNumberToObject(file, "done", card.file.done);
	cJSON_AddNumberToObject(file, "read", card.file.read);
	cJSON_AddBoolToObject(file, "offered", card.file.offered);
	cJSON_AddStringToObject(file, "result", pi_os_result_name(card.file.result));
	cJSON_AddStringToObject(file, "reason", card.file.reason);
	if (os_offer.staged) {
		cJSON_AddStringToObject(file, "watch",
					watch_name(pi_os_watch(&card, &os_offer.job, os_offer.generation)));
	}
	pi_card_unlock(&card);
}
#endif /* PI_DLINK_OS_STATUS_SIZE */
#endif /* CONFIG_APP_PI_DELTA */

/* ---- the simulator's side (sim_pi.h) ----------------------------------------------------------------- */

static void run_link_work(void)
{
	if (link_work.pending) {
		link_work.pending = false;
		link_work.work.handler(&link_work.work);
	}
}

void sim_pi_reset(void)
{
#if defined(CONFIG_APP_PI_DELTA)
	for (size_t i = 0; i < disk.used; i++) {
		memset(disk.data[i], 0, PI_SECTOR_SIZE);
	}
	disk.used = 0;
	disk.present = true;
#endif
}

void sim_pi_clear_ram(void)
{
	memset(&spis_state, 0, sizeof(spis_state));
	memset(&rx, 0, sizeof(rx));
	memset(rx_buf, 0, sizeof(rx_buf));
	memset(tx_buf, 0, sizeof(tx_buf));
	link_error = 0;
	running = false;
	last_frame_at = 0;
	last_np[0] = '\0';
	last_hb[0] = '\0';
	transfer_result = 0;
	armed = false;
	link_work.pending = false;
	memset(host_gpio_value, 0, sizeof(host_gpio_value));
#if defined(CONFIG_APP_PI_DELTA)
	tx_length = 0;
	memset(&dlink, 0, sizeof(dlink));
	served_card = NULL;
	memset(&card, 0, sizeof(card));
#if defined(PI_DLINK_OS_STATUS_SIZE)
	memset(&os_offer, 0, sizeof(os_offer));
#endif
#endif
}

void sim_pi_boot(void)
{
	/* main.c: the link last, once the update manager (and with it the card) has started. */
	pi_link_start();
	run_link_work();
}

void sim_pi_step(void)
{
	run_link_work();
}

const char *sim_pi_level(void)
{
#if defined(CONFIG_APP_PI_DELTA)
	return "delta";
#else
	return "link";
#endif
}

static int hex_value(char c)
{
	if (c >= '0' && c <= '9') {
		return c - '0';
	}
	if (c >= 'a' && c <= 'f') {
		return c - 'a' + 10;
	}
	if (c >= 'A' && c <= 'F') {
		return c - 'A' + 10;
	}
	return -1;
}

cJSON *sim_pi_state(bool running_now)
{
	cJSON *state = cJSON_CreateObject();

	cJSON_AddStringToObject(state, "level", sim_pi_level());
#if defined(CONFIG_APP_PI_DELTA)
	cJSON_AddBoolToObject(state, "card", disk.present);
	cJSON_AddNumberToObject(state, "card_sectors_written", (double)disk.used);
#endif
	if (!running_now) {
		return state;
	}
	cJSON_AddBoolToObject(state, "running", running);
	cJSON_AddBoolToObject(state, "ready", host_gpio_value[SIM_PI_READY_PIN] != 0);
	cJSON_AddNumberToObject(state, "transfers", spis_state.transfers);
	cJSON_AddNumberToObject(state, "delivered", rx.delivered);
	cJSON_AddNumberToObject(state, "duplicates", rx.duplicates);
	cJSON_AddNumberToObject(state, "polls", rx.polls);
	cJSON_AddNumberToObject(state, "bad", rx.bad);
	cJSON_AddNumberToObject(state, "bad_crc", rx.bad_crc);
	cJSON_AddStringToObject(state, "last_np", last_np);
	cJSON_AddStringToObject(state, "last_hb", last_hb);
#if defined(CONFIG_APP_PI_DELTA)
	cJSON_AddNumberToObject(state, "answered", dlink.answered);
	cJSON_AddNumberToObject(state, "refused", dlink.errors);
	cJSON_AddBoolToObject(state, "card_open", card.open);
#if defined(PI_DLINK_OS_STATUS_SIZE)
	/* From 1.20.2: what the Pi last said of itself (OS_STATUS), which the board keeps in RAM. */
	if (card.os.known) {
		cJSON *os = cJSON_AddObjectToObject(state, "os");
		char slot[2] = { (char)card.os.slot, '\0' };

		cJSON_AddStringToObject(os, "slot", slot);
		cJSON_AddBoolToObject(os, "trial", card.os.trial != 0);
		cJSON_AddNumberToObject(os, "last", card.os.last);
		cJSON_AddStringToObject(os, "version", card.os.version);
	}
	add_file_state(state);
#endif
#endif
	return state;
}

/* One transfer of PI_FRAME_SIZE bytes: what the Pi clocks out (hex), and what the board clocked out. */
static cJSON *transfer(const char *hex, const char **error_class, char *error, size_t error_len)
{
	uint8_t mosi[PI_FRAME_SIZE];
	uint8_t miso[PI_FRAME_SIZE];
	char out[2 * PI_FRAME_SIZE + 1];
	size_t length = strlen(hex);
	bool was_ready = host_gpio_value[SIM_PI_READY_PIN] != 0;
	cJSON *fields;

	if (length % 2 != 0 || length > 2 * PI_FRAME_SIZE) {
		(void)snprintf(error, error_len, "\"hex\" is up to %d bytes in hex", PI_FRAME_SIZE);
		return NULL;
	}
	memset(mosi, 0, sizeof(mosi));
	for (size_t i = 0; i < length / 2; i++) {
		int high = hex_value(hex[2 * i]);
		int low = hex_value(hex[2 * i + 1]);

		if (high < 0 || low < 0) {
			(void)snprintf(error, error_len, "\"hex\" is up to %d bytes in hex", PI_FRAME_SIZE);
			return NULL;
		}
		mosi[i] = (uint8_t)(high << 4 | low);
	}
	(void)error_class;

	/* Not armed: the peripheral clocks out its def-char, 0xff, and takes nothing in. */
	memset(miso, 0xff, sizeof(miso));
	spis_state.transfers++;
	if (spis_state.armed) {
		spi_callback_t callback = spis_state.callback;
		size_t taken = MIN(sizeof(mosi), spis_state.rx_len);

		/* What was armed, then the overrun character, 0xff, as the nRF SPIS sends. */
		memcpy(miso, spis_state.tx, MIN(spis_state.tx_len, sizeof(miso)));
		memcpy(spis_state.rx, mosi, taken);
		spis_state.armed = false;
		callback(NULL, (int)taken, spis_state.userdata);
		run_link_work();
	}

	for (size_t i = 0; i < sizeof(miso); i++) {
		(void)snprintf(out + 2 * i, 3, "%02x", miso[i]);
	}
	fields = cJSON_CreateObject();
	cJSON_AddBoolToObject(fields, "ready_before", was_ready);
	cJSON_AddStringToObject(fields, "hex", out);
	cJSON_AddItemToObject(fields, "pi", sim_pi_state(true));
	return fields;
}

cJSON *sim_pi_command(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	const char *op = cJSON_GetStringValue(cJSON_GetObjectItem(command, "op"));

	*error_class = "argument";
	if (op != NULL && strcmp(op, "transfer") == 0) {
		const char *hex = cJSON_GetStringValue(cJSON_GetObjectItem(command, "hex"));

		if (hex == NULL) {
			(void)snprintf(error, error_len, "\"hex\" is what the Pi clocks out");
			return NULL;
		}
		return transfer(hex, error_class, error, error_len);
	}
	if (op != NULL && strcmp(op, "state") == 0) {
		cJSON *fields = cJSON_CreateObject();

		cJSON_AddItemToObject(fields, "pi", sim_pi_state(true));
		return fields;
	}
#if defined(CONFIG_APP_PI_DELTA)
	if (op != NULL && strcmp(op, "card") == 0) {
		const cJSON *present = cJSON_GetObjectItem(command, "present");
		cJSON *fields;

		if (!cJSON_IsBool(present)) {
			(void)snprintf(error, error_len, "\"present\" is true or false");
			return NULL;
		}
		/* The card-detect switch: the card comes out or goes back in. The board finds out when it reads. */
		disk.present = cJSON_IsTrue(present);
		fields = cJSON_CreateObject();
		cJSON_AddItemToObject(fields, "pi", sim_pi_state(true));
		return fields;
	}
	if (op != NULL && strcmp(op, "load_card") == 0) {
		const char *path = cJSON_GetStringValue(cJSON_GetObjectItem(command, "path"));
		cJSON *fields;

		if (path == NULL) {
			(void)snprintf(error, error_len, "\"path\" is a card image (tools/pi_image.py card)");
			return NULL;
		}
		if (load_card(path, error, error_len) != 0) {
			return NULL;
		}
		fields = cJSON_CreateObject();
		cJSON_AddNumberToObject(fields, "sectors", (double)disk.used);
		return fields;
	}
#if defined(PI_DLINK_OS_STATUS_SIZE)
	if (op != NULL && strcmp(op, "os_file") == 0) {
		return os_file(command, error, error_len);
	}
#endif
#endif
#if defined(PI_DLINK_OS_STATUS_SIZE)
	(void)snprintf(error, error_len, "\"op\" is transfer, state, card, load_card or os_file");
#elif defined(CONFIG_APP_PI_DELTA)
	(void)snprintf(error, error_len, "\"op\" is transfer, state, card or load_card");
#else
	(void)snprintf(error, error_len, "\"op\" is transfer or state");
#endif
	return NULL;
}

#else /* !SIM_PI */

void sim_pi_reset(void)
{
}

void sim_pi_clear_ram(void)
{
}

void sim_pi_boot(void)
{
}

void sim_pi_step(void)
{
}

const char *sim_pi_level(void)
{
	return NULL;
}

cJSON *sim_pi_state(bool running_now)
{
	(void)running_now;
	return NULL;
}

cJSON *sim_pi_command(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	(void)command;
	*error_class = "unsupported";
	(void)snprintf(error, error_len, "this simulator has no Pi link: make sim SIM_SRC=<a firmware with src/pi>");
	return NULL;
}

#endif /* SIM_PI */
