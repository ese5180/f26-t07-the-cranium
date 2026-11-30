/*
 * The board's side of a Raspberry Pi delta update (src/pi/), on the host, for
 * firmware/tests/hil/test_pi_delta.py and tools/pi_delta_sim.py. The SD card is a file; the server
 * is a package file that tools/pi_image.py built; the signature is checked for real, with MCUboot's
 * own ECDSA (tinycrypt), against the public key given.
 *
 *   pi_delta_harness update CARD PACKAGE VERSION SHA256 PUBKEY [options]
 *       Run the update onto CARD (created if missing). PUBKEY is the uncompressed P-256 point, in
 *       hex. Prints one line: result=<reason> already=0|1 fetched= skipped= bytes= requests=
 *       changed= total=.
 *       --max-blocks N         the layout of a new card (1024)
 *       --card-sectors N       the size of a new card (the layout plus 4 MiB)
 *       --drop-after BYTES     the connection drops after that many bytes
 *       --cut-after-writes N   the power goes at that write, half way through it
 *       --corrupt-at OFFSET    the byte at that offset of the package comes wrong, every time
 *
 *   pi_delta_harness os-update CARD FILE VERSION FROM SHA256 [options]
 *       From 1.20.0, a Pi OS update (pi_os.c): download FILE whole into the card's file area, as a
 *       "pi_os" job does, and check it. FROM is the version it updates from, or "" for a full
 *       image. Prints one line: result=<reason> generation= bytes= requests= state= lba=.
 *       --job N                the job's tag (another tag offers the same file anew)
 *       --max-blocks N, --card-sectors N, --drop-after BYTES, --cut-after-writes N,
 *       --corrupt-at OFFSET    as for update
 *
 *   pi_delta_harness serve CARD [--max-blocks N] [--offer] [--busy-every N]
 *       Be the board's end of the Pi's link, as pi_link.c is: each 512 bytes on stdin is what the
 *       Pi clocked in during a transfer; for each, the 512 bytes the board clocked out during it go
 *       to stdout (the answer it had armed, then 0xff), and then it takes what came in. DATA and POLL
 *       go to the message link's receiver (pi_rx.c), delta and OS requests to pi_dlink.c, and a
 *       delivered message to pi_dlink_message() (the Pi's status, {"t":"os",...}). With
 *       --offer, the file the card holds is offered to the Pi, as a "pi_os" job offers it once it is
 *       checked. With --busy-every N, every Nth request finds the card held by the update's thread
 *       for longer than the link waits (ERROR 5, as pi_dlink.c answers it then). At the end, one line
 *       of counts on stderr, then one of the file and of what the Pi
 *       said (its status, and its result, whose reason ends the line); the card, with what the
 *       board wrote to it, is saved.
 *
 *   pi_delta_harness stream FILE VERSION FROM SHA256 [--job N] [--window BYTES] [--fail-every N]
 *       A streaming build (APP_PI_OS_STREAM): no card, the file served from the server's stand-in
 *       FILE through pi_stream.c's windows, as stream_cmd() below says.
 */

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <tinycrypt/constants.h>
#include <tinycrypt/ecc.h>
#include <tinycrypt/ecc_dsa.h>

#include "pi_card.h"
#include "pi_delta.h"
#include "pi_delta_fakes.h"
#include "pi_dlink.h"
#include "pi_frame.h"
#include "pi_os.h"
#include "pi_rx.h"
#include "pi_sha256.h"
#include "pi_stream.h"

static uint8_t public_key[64];

/* tinycrypt wants a random source for signing; the harness only verifies, so it never runs. */
int default_CSPRNG(uint8_t *dest, unsigned int size);
int default_CSPRNG(uint8_t *dest, unsigned int size)
{
	(void)dest;
	(void)size;
	return 0;
}

static bool tinycrypt_verify(const uint8_t *msg, size_t len, const uint8_t sig[PI_SIG_SIZE])
{
	struct pi_sha256 sha;
	uint8_t hash[PI_HASH_SIZE];

	pi_sha256_init(&sha);
	pi_sha256_update(&sha, msg, len);
	pi_sha256_final(&sha, hash);
	return uECC_verify(public_key, hash, sizeof(hash), sig, uECC_secp256r1()) == TC_CRYPTO_SUCCESS;
}

static int hex_nibble(char c)
{
	if (c >= '0' && c <= '9') {
		return c - '0';
	}
	if (c >= 'a' && c <= 'f') {
		return c - 'a' + 10;
	}
	return -1;
}

static bool parse_hex(const char *text, uint8_t *out, size_t size)
{
	if (strlen(text) != 2 * size) {
		return false;
	}
	for (size_t i = 0; i < size; i++) {
		int hi = hex_nibble(text[2 * i]);
		int lo = hex_nibble(text[2 * i + 1]);

		if (hi < 0 || lo < 0) {
			return false;
		}
		out[i] = (uint8_t)(hi << 4 | lo);
	}
	return true;
}

static uint8_t *read_file(const char *path, uint64_t *size)
{
	FILE *f = fopen(path, "rb");
	uint8_t *data;
	long length;

	if (f == NULL) {
		return NULL;
	}
	fseek(f, 0, SEEK_END);
	length = ftell(f);
	fseek(f, 0, SEEK_SET);
	data = malloc(length > 0 ? (size_t)length : 1);
	if (data == NULL || fread(data, 1, (size_t)length, f) != (size_t)length) {
		fclose(f);
		free(data);
		return NULL;
	}
	fclose(f);
	*size = (uint64_t)length;
	return data;
}

static bool load_card(struct fake_disk *disk, const char *path, uint64_t sectors)
{
	uint64_t size = 0;
	uint8_t *data = read_file(path, &size);

	if (data == NULL) {
		fake_disk_create(disk, sectors);
		return disk->data != NULL;
	}
	memset(disk, 0, sizeof(*disk));
	disk->data = data;
	disk->sectors = size / PI_SECTOR_SIZE;
	disk->writes_left = -1;
	disk->pull_after = -1;
	return true;
}

static bool save_card(const struct fake_disk *disk, const char *path)
{
	FILE *f = fopen(path, "wb");
	bool ok;

	if (f == NULL) {
		return false;
	}
	ok = fwrite(disk->data, PI_SECTOR_SIZE, (size_t)disk->sectors, f) == disk->sectors;
	return fclose(f) == 0 && ok;
}

static long long option(int argc, char **argv, const char *name, long long fallback)
{
	for (int i = 0; i + 1 < argc; i++) {
		if (strcmp(argv[i], name) == 0) {
			return strtoll(argv[i + 1], NULL, 0);
		}
	}
	return fallback;
}

static int update(int argc, char **argv)
{
	struct pi_delta_config config = {
		.default_max_blocks = (uint32_t)option(argc, argv, "--max-blocks", 1024),
		.run_blocks = 16,
		.block_attempts = 3,
		.skip_save_every = 64,
		.table_save_every = 64,
	};
	struct pi_card_layout layout;
	struct fake_disk disk;
	struct fake_server server;
	struct pi_card card;
	struct pi_delta delta;
	struct pi_fetch fetch = { .get = fake_server_get, .ctx = &server };
	struct pi_delta_job job;
	uint8_t point[65];
	uint64_t package_size = 0;
	uint8_t *package;
	bool already = false;
	enum pi_err err;
	long long cut;

	if (argc < 7) {
		return 2;
	}
	memset(&job, 0, sizeof(job));
	if (strlen(argv[4]) > PI_VERSION_MAX || !parse_hex(argv[5], job.sha256, PI_HASH_SIZE) ||
	    !parse_hex(argv[6], point, sizeof(point)) || point[0] != 0x04) {
		fprintf(stderr, "bad arguments\n");
		return 2;
	}
	strcpy(job.version, argv[4]);
	memcpy(public_key, point + 1, sizeof(public_key));

	pi_card_layout_for(config.default_max_blocks, &layout);
	if (!load_card(&disk, argv[2],
		       (uint64_t)option(argc, argv, "--card-sectors",
					(long long)(layout.mirror_lba + 8192)))) {
		fprintf(stderr, "cannot make the card\n");
		return 2;
	}
	package = read_file(argv[3], &package_size);
	if (package == NULL) {
		fprintf(stderr, "cannot read the package\n");
		return 2;
	}
	memset(&server, 0, sizeof(server));
	server.package = package;
	server.size = package_size;
	server.max_piece = 2048;
	server.seed = 99;
	server.drop_after = option(argc, argv, "--drop-after", -1);
	server.stop_after = -1;
	if (option(argc, argv, "--corrupt-at", -1) >= 0) {
		server.corrupt_from = (uint64_t)option(argc, argv, "--corrupt-at", -1);
		server.corrupt_to = server.corrupt_from + 1;
		server.corrupt_times = 1 << 30;
	}
	cut = option(argc, argv, "--cut-after-writes", -1);
	disk.writes_left = (long)cut;

	pi_card_init(&card, &fake_disk_ops, &disk);
	pi_delta_init(&delta, &card, &config, &fetch, tinycrypt_verify, NULL);
	err = pi_delta_run(&delta, &job, &already);

	printf("result=%s already=%d fetched=%u skipped=%u bytes=%llu requests=%u changed=%u total=%u\n",
	       pi_err_reason(err), already ? 1 : 0, delta.stats.blocks_fetched,
	       delta.stats.blocks_skipped, (unsigned long long)delta.stats.bytes_fetched,
	       delta.stats.requests, delta.stats.changed, delta.stats.blocks_total);
	if (!save_card(&disk, argv[2])) {
		fprintf(stderr, "cannot write the card\n");
		return 2;
	}
	free(package);
	fake_disk_free(&disk);
	return 0;
}

static bool has_flag(int argc, char **argv, const char *name)
{
	for (int i = 0; i < argc; i++) {
		if (strcmp(argv[i], name) == 0) {
			return true;
		}
	}
	return false;
}

static int os_update(int argc, char **argv)
{
	struct pi_os_config config = {
		.default_max_blocks = (uint32_t)option(argc, argv, "--max-blocks", 1024),
		.save_every = 64,
		.attempts = 2,
	};
	struct pi_card_layout layout;
	struct fake_disk disk;
	struct fake_server server;
	struct pi_card card;
	struct pi_os os;
	struct pi_fetch fetch = { .get = fake_server_get, .ctx = &server };
	struct pi_os_job job;
	uint8_t io[PI_SECTOR_SIZE];
	uint64_t file_size = 0;
	uint8_t *file;
	enum pi_err err;

	if (argc < 7) {
		return 2;
	}
	memset(&job, 0, sizeof(job));
	if (!pi_os_version_valid(argv[4], strlen(argv[4]) + 1) ||
	    (argv[5][0] != '\0' && !pi_os_version_valid(argv[5], strlen(argv[5]) + 1)) ||
	    !parse_hex(argv[6], job.sha256, PI_HASH_SIZE)) {
		fprintf(stderr, "bad arguments\n");
		return 2;
	}
	strcpy(job.version, argv[4]);
	strcpy(job.from, argv[5]);
	job.tag = (uint32_t)option(argc, argv, "--job", 1);

	pi_card_layout_for(config.default_max_blocks, &layout);
	file = read_file(argv[3], &file_size);
	if (file == NULL || file_size == 0 || file_size > UINT32_MAX) {
		fprintf(stderr, "cannot read the file\n");
		return 2;
	}
	job.size = (uint32_t)file_size;
	if (!load_card(&disk, argv[2],
		       (uint64_t)option(argc, argv, "--card-sectors",
					(long long)(layout.mirror_lba + 8192 + file_size / 512)))) {
		fprintf(stderr, "cannot make the card\n");
		return 2;
	}
	memset(&server, 0, sizeof(server));
	server.package = file;
	server.size = file_size;
	server.max_piece = 2048;
	server.seed = 77;
	server.drop_after = option(argc, argv, "--drop-after", -1);
	server.stop_after = -1;
	if (option(argc, argv, "--corrupt-at", -1) >= 0) {
		server.corrupt_from = (uint64_t)option(argc, argv, "--corrupt-at", -1);
		server.corrupt_to = server.corrupt_from + 1;
		server.corrupt_times = 1 << 30;
	}
	disk.writes_left = (long)option(argc, argv, "--cut-after-writes", -1);

	pi_card_init(&card, &fake_disk_ops, &disk);
	pi_os_init(&os, &card, &config, &fetch, io, NULL);
	err = pi_os_run(&os, &job);
	printf("result=%s generation=%u bytes=%llu requests=%u state=%u lba=%llu\n", pi_err_reason(err),
	       card.file.generation, (unsigned long long)os.bytes_fetched, server.requests, card.file.state,
	       (unsigned long long)card.file.lba);
	if (!save_card(&disk, argv[2])) {
		fprintf(stderr, "cannot write the card\n");
		return 2;
	}
	free(file);
	fake_disk_free(&disk);
	return 0;
}

static int serve(int argc, char **argv)
{
	struct fake_disk disk;
	struct pi_card card;
	struct pi_dlink link;
	struct pi_rx link_rx;
	struct pi_frame frame;
	enum pi_rx_result result;
	uint8_t rx[PI_FRAME_SIZE];
	uint8_t tx[PI_FRAME_SIZE];
	long busy_every = 0;
	unsigned long requests = 0;

	if (argc < 3 || !load_card(&disk, argv[2], 0) || disk.sectors == 0) {
		fprintf(stderr, "cannot read the card\n");
		return 2;
	}
	pi_card_init(&card, &fake_disk_ops, &disk);
	(void)pi_card_open(&card, (uint32_t)option(argc, argv, "--max-blocks", 1024));
	/* As pi_delta_ota.c offers a checked file while its job waits for the Pi. */
	card.file.offered = has_flag(argc, argv, "--offer") && card.file.state == PI_FILE_READY;
	pi_dlink_init(&link, &card);
	pi_rx_init(&link_rx);
	busy_every = option(argc, argv, "--busy-every", 0);
	/* Before the first transfer the board arms STATUS; after an answer, it clocks out 0xff. */
	memset(tx, 0xff, sizeof(tx));
	(void)pi_rx_status(&link_rx, tx, sizeof(tx));

	while (fread(rx, 1, sizeof(rx), stdin) == sizeof(rx)) {
		if (fwrite(tx, 1, sizeof(tx), stdout) != sizeof(tx)) {
			return 3;
		}
		fflush(stdout);
		result = pi_rx_handle(&link_rx, rx, sizeof(rx), &frame);
		memset(tx, 0xff, sizeof(tx));
		if (result == PI_RX_DELIVER) {
			/* As pi_link.c: cleaned, then the Pi's status, if it is one, to pi_dlink.c. */
			pi_rx_clean_text((uint8_t *)frame.payload, frame.length);
			(void)pi_dlink_message(&link, frame.payload, frame.length);
		}
		if (result == PI_RX_DELTA && busy_every > 0) {
			disk.held = ++requests % (unsigned long)busy_every == 0;
		}
		(void)pi_dlink_answer(&link, &link_rx, result, &frame, tx, sizeof(tx));
		disk.held = false;
	}
	fprintf(stderr,
		"answered=%u refused=%u delta=%u delivered=%u duplicates=%u polls=%u bad=%u bad_crc=%u "
		"unknown=%u busy=%u\n",
		link.answered, link.errors, link_rx.delta, link_rx.delivered, link_rx.duplicates,
		link_rx.polls, link_rx.bad, link_rx.bad_crc, link_rx.unknown, disk.lock_timeouts);
	fprintf(stderr,
		"file_state=%u generation=%u read=%u result=%s os_known=%d os_slot=%c os_trial=%u "
		"os_last=%s os_version=%s reason=%s\n",
		card.file.state, card.file.generation, card.file.read, pi_os_result_name(card.file.result),
		card.os.known ? 1 : 0, card.os.slot != 0 ? card.os.slot : '-', card.os.trial,
		pi_os_result_name(card.os.last), card.os.version[0] != '\0' ? card.os.version : "-",
		card.file.reason);
	/* What the board wrote (a Pi's result, kept with the file) stays on the card, as on a real one. */
	if (!save_card(&disk, argv[2])) {
		fprintf(stderr, "cannot write the card\n");
		return 2;
	}
	fake_disk_free(&disk);
	return 0;
}

/*
 * pi_delta_harness stream FILE VERSION FROM SHA256 [--job N] [--window BYTES] [--fail-every N]
 *     A streaming build (APP_PI_OS_STREAM, pi_stream.h), with no card: the "pi_os" job of FILE is
 *     offered at once, as pi_os_run() makes it ready with cfg.stream, and the link is served as
 *     `serve --offer` serves it. The windows are filled from FILE as the update's thread fills them
 *     from the server: after the transfer whose request wanted one, so that request was answered
 *     "busy" (ERROR 5, state 0) and the Pi asks again. --fail-every N: every Nth fill fails, and is
 *     asked for again. At the end, the same two lines as serve, the first with the stream's counts.
 */
static int stream_cmd(int argc, char **argv)
{
	struct pi_os_config config = {
		.default_max_blocks = 1024,
		.save_every = 64,
		.attempts = 2,
		.stream = true,
	};
	static uint8_t window_buf[PI_STREAM_WINDOWS * 8192];
	struct pi_stream stream;
	struct pi_card card;
	struct pi_os os;
	struct pi_os_job job;
	struct pi_dlink link;
	struct pi_rx link_rx;
	struct pi_frame frame;
	enum pi_rx_result result;
	uint8_t io[PI_SECTOR_SIZE];
	uint8_t rx[PI_FRAME_SIZE];
	uint8_t tx[PI_FRAME_SIZE];
	uint64_t file_size = 0;
	uint8_t *file;
	uint32_t window = (uint32_t)option(argc, argv, "--window", 1024);
	long fail_every = option(argc, argv, "--fail-every", 0);
	unsigned long fills = 0;
	enum pi_err err;

	if (argc < 6 || window < PI_SECTOR_SIZE || window > sizeof(window_buf) / PI_STREAM_WINDOWS ||
	    window % PI_SECTOR_SIZE != 0) {
		fprintf(stderr, "bad arguments\n");
		return 2;
	}
	memset(&job, 0, sizeof(job));
	if (!pi_os_version_valid(argv[3], strlen(argv[3]) + 1) ||
	    (argv[4][0] != '\0' && !pi_os_version_valid(argv[4], strlen(argv[4]) + 1)) ||
	    !parse_hex(argv[5], job.sha256, PI_HASH_SIZE)) {
		fprintf(stderr, "bad arguments\n");
		return 2;
	}
	strcpy(job.version, argv[3]);
	strcpy(job.from, argv[4]);
	job.tag = (uint32_t)option(argc, argv, "--job", 1);
	file = read_file(argv[2], &file_size);
	if (file == NULL || file_size == 0 || file_size > UINT32_MAX) {
		fprintf(stderr, "cannot read the file\n");
		return 2;
	}
	job.size = (uint32_t)file_size;

	/* As pi_delta_ota_init() sets it up: the stream's card, then the update on it. */
	pi_card_init(&card, &pi_stream_disk_ops, &stream);
	pi_stream_init(&stream, &card, window_buf, window, NULL);
	pi_os_init(&os, &card, &config, NULL, io, NULL);
	err = pi_os_run(&os, &job);
	if (err != PI_OK) {
		fprintf(stderr, "pi_os_run: %s\n", pi_err_reason(err));
		return 2;
	}
	card.file.offered = true;
	pi_dlink_init(&link, &card);
	pi_rx_init(&link_rx);
	memset(tx, 0xff, sizeof(tx));
	(void)pi_rx_status(&link_rx, tx, sizeof(tx));

	while (fread(rx, 1, sizeof(rx), stdin) == sizeof(rx)) {
		struct pi_stream_fill fill;

		if (fwrite(tx, 1, sizeof(tx), stdout) != sizeof(tx)) {
			return 3;
		}
		fflush(stdout);
		result = pi_rx_handle(&link_rx, rx, sizeof(rx), &frame);
		memset(tx, 0xff, sizeof(tx));
		if (result == PI_RX_DELIVER) {
			pi_rx_clean_text((uint8_t *)frame.payload, frame.length);
			(void)pi_dlink_message(&link, frame.payload, frame.length);
		}
		(void)pi_dlink_answer(&link, &link_rx, result, &frame, tx, sizeof(tx));
		/* The update's thread, between two transfers: what the answer just asked for. */
		while (pi_stream_next_fill(&stream, &fill)) {
			bool ok = fail_every <= 0 || ++fills % (unsigned long)fail_every != 0;

			if (ok) {
				memcpy(stream.win[fill.slot].buf, file + fill.offset, fill.len);
			}
			pi_stream_filled(&stream, &fill, ok);
			if (!ok) {
				break;
			}
		}
	}
	fprintf(stderr,
		"answered=%u refused=%u pending=%u hits=%u misses=%u fills=%u failed_fills=%u delivered=%u "
		"polls=%u bad=%u bad_crc=%u\n",
		link.answered, link.errors, link.pending, stream.hits, stream.misses, stream.fills,
		stream.failed_fills, link_rx.delivered, link_rx.polls, link_rx.bad, link_rx.bad_crc);
	fprintf(stderr,
		"file_state=%u generation=%u read=%u result=%s os_known=%d os_slot=%c os_trial=%u "
		"os_last=%s os_version=%s reason=%s\n",
		card.file.state, card.file.generation, card.file.read, pi_os_result_name(card.file.result),
		card.os.known ? 1 : 0, card.os.slot != 0 ? card.os.slot : '-', card.os.trial,
		pi_os_result_name(card.os.last), card.os.version[0] != '\0' ? card.os.version : "-",
		card.file.reason);
	free(file);
	return 0;
}

int main(int argc, char **argv)
{
	if (argc >= 2 && strcmp(argv[1], "update") == 0) {
		return update(argc, argv);
	}
	if (argc >= 2 && strcmp(argv[1], "stream") == 0) {
		return stream_cmd(argc, argv);
	}
	if (argc >= 2 && strcmp(argv[1], "serve") == 0) {
		return serve(argc, argv);
	}
	if (argc >= 2 && strcmp(argv[1], "os-update") == 0) {
		return os_update(argc, argv);
	}
	fprintf(stderr, "usage: pi_delta_harness update|os-update|serve ... (see the top of pi_delta_harness.c)\n");
	return 2;
}
