/*
 * A Pi OS update streamed from the server instead of kept on an SD card (APP_PI_OS_STREAM).
 *
 * The board's Pi OS code (pi_os.c, pi_dlink.c) works on a card (pi_card.h). This is a card with no
 * card under it, for a board without one: its sector operations keep the file area's header in RAM,
 * read every other sector of the layout as zeros (an empty card), and read the file's own sectors out
 * of PI_STREAM_WINDOWS read-ahead windows that the update's thread fills from the server with range
 * requests. A sector that no window holds yet is -EAGAIN (PI_ERR_PENDING): the window that holds it is
 * asked for, and the Pi's FILE_READ is answered "busy, send it again" (ERROR 5, state 0) until it is
 * there. While the Pi reads the second half of a window, the next one is asked for ahead.
 *
 * Why three windows: the Pi pipelines, so when it hears "busy" for one FILE_READ the next is already
 * sent, and a FILE_READ (480 bytes) may cross from one window into the next. The two reads in flight
 * can want three windows; with two, each one's window pushes out the other's, and neither is ever
 * answered. A window to fill takes the place of the one read longest ago.
 *
 * Nothing of the file is checked on the board: its SHA-256 and its signature are checked by the Pi,
 * which applies nothing that fails either (cranium_fetch.py, cranium_ota.py).
 *
 * The file's sectors are found from the card's own record of the file (card->file: lba, size,
 * generation), read under the card's lock, which is the lock these operations provide: the sector
 * operations run with it held; pi_stream_next_fill(), pi_stream_filled() and pi_stream_reset() take it.
 * A window is keyed by the file's generation, so a new file never reads an old one's bytes.
 *
 * Plain C, with the lock given as functions: tested on the host (pi_delta_harness stream).
 */

#ifndef PI_STREAM_H_
#define PI_STREAM_H_

#include <stdbool.h>
#include <stdint.h>

#include "pi_card.h"

/* The size the card says it has: room for the default layout and any file under 4 GiB. 32 GiB. */
#define PI_STREAM_SECTORS (1ull << 26)

/* Sectors kept in RAM: the two copies of the file area's header. */
#define PI_STREAM_KEPT 2u

/* Read-ahead windows: see above for why three. */
#define PI_STREAM_WINDOWS 3u

struct pi_stream_lock {
	void (*lock)(void *ctx);
	void (*unlock)(void *ctx);
	/* true with the lock taken, false if it did not come within wait_ms. */
	bool (*lock_within)(void *ctx, uint32_t wait_ms);
	/* A window is wanted: wake the thread that fills them. May be NULL (the host fills between transfers). */
	void (*wake)(void *ctx);
	void *ctx;
};

struct pi_stream_window {
	uint8_t *buf;
	uint32_t index;
	uint32_t generation;
	uint32_t len;
	/* When the Pi last read from it (a count of reads): the oldest makes way. */
	uint32_t used;
	bool valid;
};

struct pi_stream {
	const struct pi_card *card;
	struct pi_stream_lock lk;
	/* Bytes in each window: a multiple of the sector size. */
	uint32_t window;
	struct pi_stream_window win[PI_STREAM_WINDOWS];
	uint32_t clock;

	uint8_t kept[PI_STREAM_KEPT][PI_SECTOR_SIZE];

	/* A window asked for because the Pi needs it now; and one asked for ahead. */
	bool want;
	uint32_t want_index;
	bool ahead;
	uint32_t ahead_index;

	/* Counts, for the tests and the log. */
	uint32_t hits;
	uint32_t misses;
	uint32_t fills;
	uint32_t failed_fills;
};

/* The card's operations: the ctx given to pi_card_init() with them is the struct pi_stream. */
extern const struct pi_disk_ops pi_stream_disk_ops;

/*
 * buf holds PI_STREAM_WINDOWS * window bytes, window a multiple of PI_SECTOR_SIZE. card is the card
 * these operations serve (pi_card_init(card, &pi_stream_disk_ops, stream)). lk may be NULL (no lock).
 */
void pi_stream_init(struct pi_stream *s, const struct pi_card *card, uint8_t *buf, uint32_t window,
		    const struct pi_stream_lock *lk);

/* A window to fill, for the update's thread. */
struct pi_stream_fill {
	uint8_t slot;
	uint32_t index;
	uint32_t generation;
	/* Bytes of the file: offset to offset + len - 1, into s->win[slot].buf. */
	uint32_t offset;
	uint32_t len;
};

/*
 * The next window to fetch, the one the Pi needs now before one asked for ahead: true with *fill set
 * and that slot taken out of use until pi_stream_filled(). False if nothing is wanted. Takes the lock.
 */
bool pi_stream_next_fill(struct pi_stream *s, struct pi_stream_fill *fill);

/*
 * The fetch is done: ok, s->win[fill->slot].buf holds fill->len bytes of the file from fill->offset.
 * A failed one is asked for again, for the thread's next try. Takes the lock.
 */
void pi_stream_filled(struct pi_stream *s, const struct pi_stream_fill *fill, bool ok);

/* Forget every window and anything asked for (a job that ended). Takes the lock. */
void pi_stream_reset(struct pi_stream *s);

#endif /* PI_STREAM_H_ */
