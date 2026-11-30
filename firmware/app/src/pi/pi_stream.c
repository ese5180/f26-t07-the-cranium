/*
 * A Pi OS update streamed from the server: see pi_stream.h.
 */

#include "pi_stream.h"

#include <errno.h>
#include <string.h>

static void lock(struct pi_stream *s)
{
	if (s->lk.lock != NULL) {
		s->lk.lock(s->lk.ctx);
	}
}

static void unlock(struct pi_stream *s)
{
	if (s->lk.unlock != NULL) {
		s->lk.unlock(s->lk.ctx);
	}
}

static void wake(struct pi_stream *s)
{
	if (s->lk.wake != NULL) {
		s->lk.wake(s->lk.ctx);
	}
}

void pi_stream_init(struct pi_stream *s, const struct pi_card *card, uint8_t *buf, uint32_t window,
		    const struct pi_stream_lock *lk)
{
	memset(s, 0, sizeof(*s));
	s->card = card;
	s->window = window;
	for (uint32_t i = 0; i < PI_STREAM_WINDOWS; i++) {
		s->win[i].buf = buf + (size_t)i * window;
	}
	if (lk != NULL) {
		s->lk = *lk;
	}
}

/* The kept sector for lba: the file area's header copies, and nothing else. */
static uint8_t *kept(struct pi_stream *s, uint64_t lba)
{
	if (lba >= PI_FILE_HEADER_LBA && lba < PI_FILE_HEADER_LBA + PI_STREAM_KEPT) {
		return s->kept[lba - PI_FILE_HEADER_LBA];
	}
	return NULL;
}

/* The byte of the file at sector lba, if lba is one of the file's: true with *offset set. */
static bool file_offset(const struct pi_stream *s, uint64_t lba, uint32_t *offset)
{
	const struct pi_card_file *f = &s->card->file;
	uint64_t sectors = ((uint64_t)f->size + PI_SECTOR_SIZE - 1) / PI_SECTOR_SIZE;

	if (f->state == PI_FILE_NONE || f->size == 0 || lba < f->lba || lba >= f->lba + sectors) {
		return false;
	}
	*offset = (uint32_t)((lba - f->lba) * PI_SECTOR_SIZE);
	return true;
}

static int window_of(const struct pi_stream *s, uint32_t index, uint32_t generation)
{
	for (uint32_t i = 0; i < PI_STREAM_WINDOWS; i++) {
		if (s->win[i].valid && s->win[i].index == index && s->win[i].generation == generation) {
			return (int)i;
		}
	}
	return -1;
}

/* The next window, asked for ahead once the Pi reads the second half of this one. */
static void read_ahead(struct pi_stream *s, uint32_t index, uint32_t at)
{
	const struct pi_card_file *f = &s->card->file;
	uint32_t next = index + 1;

	if (at % s->window < s->window / 2 || (uint64_t)next * s->window >= f->size) {
		return;
	}
	if (window_of(s, next, f->generation) >= 0 || (s->ahead && s->ahead_index == next)) {
		return;
	}
	s->ahead = true;
	s->ahead_index = next;
	wake(s);
}

/* One sector of the file, from a window; -EAGAIN (and the window asked for) if none holds it. */
static int read_file_sector(struct pi_stream *s, uint32_t offset, uint8_t *out)
{
	const struct pi_card_file *f = &s->card->file;
	uint32_t index = offset / s->window;
	uint32_t in = offset % s->window;
	int w = window_of(s, index, f->generation);
	uint32_t have;

	if (w < 0) {
		s->misses++;
		/* The first of the Pi's reads to miss is the one it waits on: it keeps the place. */
		if (!s->want) {
			s->want = true;
			s->want_index = index;
		} else if (s->want_index != index && !s->ahead) {
			s->ahead = true;
			s->ahead_index = index;
		}
		wake(s);
		return -EAGAIN;
	}
	s->hits++;
	s->win[w].used = ++s->clock;
	have = s->win[w].len > in ? s->win[w].len - in : 0;
	have = have < PI_SECTOR_SIZE ? have : PI_SECTOR_SIZE;
	memcpy(out, s->win[w].buf + in, have);
	memset(out + have, 0, PI_SECTOR_SIZE - have);
	read_ahead(s, index, offset);
	return 0;
}

static int op_read(void *ctx, uint64_t lba, uint8_t *buf, uint32_t count)
{
	struct pi_stream *s = ctx;

	for (uint32_t i = 0; i < count; i++) {
		uint8_t *out = buf + (size_t)i * PI_SECTOR_SIZE;
		uint8_t *k = kept(s, lba + i);
		uint32_t offset;

		if (k != NULL) {
			memcpy(out, k, PI_SECTOR_SIZE);
		} else if (file_offset(s, lba + i, &offset)) {
			int err = read_file_sector(s, offset, out);

			if (err != 0) {
				return err;
			}
		} else {
			/* Anything else of the layout: an empty card's zeros. */
			memset(out, 0, PI_SECTOR_SIZE);
		}
	}
	return 0;
}

static int op_write(void *ctx, uint64_t lba, const uint8_t *buf, uint32_t count)
{
	struct pi_stream *s = ctx;

	/* Only the file's header is ever written: a delta update's mirror has no card to go on. */
	for (uint32_t i = 0; i < count; i++) {
		if (kept(s, lba + i) == NULL) {
			return -EIO;
		}
	}
	for (uint32_t i = 0; i < count; i++) {
		memcpy(kept(s, lba + i), buf + (size_t)i * PI_SECTOR_SIZE, PI_SECTOR_SIZE);
	}
	return 0;
}

static int op_open(void *ctx, uint64_t *sectors)
{
	(void)ctx;
	*sectors = PI_STREAM_SECTORS;
	return 0;
}

static bool op_present(void *ctx)
{
	(void)ctx;
	return true;
}

static void op_lock(void *ctx)
{
	lock(ctx);
}

static void op_unlock(void *ctx)
{
	unlock(ctx);
}

static bool op_lock_within(void *ctx, uint32_t wait_ms)
{
	struct pi_stream *s = ctx;

	if (s->lk.lock_within != NULL) {
		return s->lk.lock_within(s->lk.ctx, wait_ms);
	}
	lock(s);
	return true;
}

const struct pi_disk_ops pi_stream_disk_ops = {
	.read = op_read,
	.write = op_write,
	.open = op_open,
	.present = op_present,
	.lock = op_lock,
	.unlock = op_unlock,
	.lock_within = op_lock_within,
};

/* The slot a new window goes in: an empty one, else the one the Pi read from longest ago. */
static uint8_t slot_to_fill(const struct pi_stream *s)
{
	uint8_t best = 0;

	for (uint8_t i = 0; i < PI_STREAM_WINDOWS; i++) {
		if (!s->win[i].valid) {
			return i;
		}
		if (s->win[i].used < s->win[best].used) {
			best = i;
		}
	}
	return best;
}

bool pi_stream_next_fill(struct pi_stream *s, struct pi_stream_fill *fill)
{
	const struct pi_card_file *f;
	bool found = false;

	lock(s);
	f = &s->card->file;
	while (!found && (s->want || s->ahead)) {
		uint32_t index;

		if (s->want) {
			index = s->want_index;
			s->want = false;
		} else {
			index = s->ahead_index;
			s->ahead = false;
		}
		if (f->state == PI_FILE_NONE || (uint64_t)index * s->window >= f->size ||
		    window_of(s, index, f->generation) >= 0) {
			continue;
		}
		fill->slot = slot_to_fill(s);
		fill->index = index;
		fill->generation = f->generation;
		fill->offset = index * s->window;
		fill->len = f->size - fill->offset < s->window ? f->size - fill->offset : s->window;
		s->win[fill->slot].valid = false;
		found = true;
	}
	unlock(s);
	return found;
}

void pi_stream_filled(struct pi_stream *s, const struct pi_stream_fill *fill, bool ok)
{
	struct pi_stream_window *w = &s->win[fill->slot];

	lock(s);
	if (ok && fill->generation == s->card->file.generation) {
		w->index = fill->index;
		w->generation = fill->generation;
		w->len = fill->len;
		/* As new as the newest: the window just filled is the one about to be read. */
		w->used = ++s->clock;
		w->valid = true;
		s->fills++;
	} else if (!ok) {
		s->failed_fills++;
		/* The Pi will ask for it again; the thread tries again before then. */
		if (!s->want) {
			s->want = true;
			s->want_index = fill->index;
		}
	}
	unlock(s);
}

void pi_stream_reset(struct pi_stream *s)
{
	lock(s);
	for (uint32_t i = 0; i < PI_STREAM_WINDOWS; i++) {
		s->win[i].valid = false;
	}
	s->want = false;
	s->ahead = false;
	unlock(s);
}
