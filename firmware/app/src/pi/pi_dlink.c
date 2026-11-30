/*
 * Raspberry Pi delta updates, the board's end of the Pi's SPI link: see pi_dlink.h.
 */

#include "pi_dlink.h"

#include <string.h>

#include "pi_os.h"

void pi_dlink_init(struct pi_dlink *link, struct pi_card *card)
{
	memset(link, 0, sizeof(*link));
	link->card = card;
}

/*
 * The answer's header and CRC around a payload already in place at tx + PI_FRAME_HEADER. Session and
 * ack are the message link's, as in its STATUS (pi_rx_status()), so that a sender of messages that
 * reads this frame is told nothing new; seq is the request's. Returns the frame's length.
 *
 * The same bytes as pi_frame_encode() writes (test_pi_delta.c checks that they are), but not through
 * it: every answer is built in place in the frame it goes out in, and pi_frame_encode() copies the
 * payload in with memcpy(), which C does not allow onto itself. Building it elsewhere first would take
 * another 496 bytes of RAM, which the Pi build does not have.
 */
static size_t seal(uint8_t *tx, uint8_t type, const struct pi_rx *rx, const struct pi_frame *request,
		   uint16_t length)
{
	uint32_t crc;

	tx[0] = 'C';
	tx[1] = 'L';
	tx[2] = PI_FRAME_VERSION;
	tx[3] = type;
	pi_put16(tx + 4, rx->accepted_any ? rx->session : 0);
	pi_put16(tx + 6, request->seq);
	pi_put16(tx + 8, rx->accepted_any ? rx->seq : 0);
	pi_put16(tx + 10, length);
	crc = pi_crc32(tx, PI_FRAME_HEADER + (size_t)length);
	pi_put32(tx + PI_FRAME_HEADER + length, crc);
	return PI_FRAME_HEADER + (size_t)length + PI_FRAME_CRC;
}

static uint8_t *payload_of(uint8_t *tx)
{
	return tx + PI_FRAME_HEADER;
}

static bool card_open(const struct pi_dlink *link)
{
	return link->card != NULL && link->card->open;
}

/* The file's state as the Pi is told it (FILE_INFO, and ERROR for the file requests). */
static uint8_t file_state(const struct pi_dlink *link)
{
	const struct pi_card_file *f = &link->card->file;

	if (f->state == PI_FILE_DOWNLOADING) {
		return PI_DLINK_FILE_DOWNLOADING;
	}
	if (f->state == PI_FILE_READY) {
		return f->offered ? PI_DLINK_FILE_OFFERED : PI_DLINK_FILE_HELD;
	}
	return PI_DLINK_FILE_NONE;
}

static bool file_request(uint8_t type)
{
	return type >= PI_DLINK_FILE_INFO && type <= PI_DLINK_RESULT;
}

static size_t answer_error(struct pi_dlink *link, uint8_t *tx, const struct pi_rx *rx,
			   const struct pi_frame *request, uint8_t code)
{
	uint8_t *p = payload_of(tx);
	bool open = card_open(link);

	link->errors++;
	memset(p, 0, 12);
	p[0] = code;
	if (file_request(request->type)) {
		/* The file's state and generation, as FILE_INFO gives them. */
		p[1] = open ? file_state(link) : PI_DLINK_FILE_NONE;
		pi_put32(p + 4, open ? link->card->file.generation : 0);
	} else {
		p[1] = open ? link->card->st.state : PI_STATE_EMPTY;
		pi_put32(p + 4, open ? link->card->st.generation : 0);
	}
	p[8] = request->type;
	return seal(tx, PI_DLINK_ERROR, rx, request, 12);
}

/*
 * count bytes of the card from byte `start`, through the cache of the last sector read: the Pi reads
 * in order. A sector cached under another generation of the mirror or the file, or another open of
 * the card, is read again.
 */
static enum pi_err copy_out(struct pi_dlink *link, uint64_t start, uint32_t count, uint8_t *out,
			    uint16_t *length)
{
	struct pi_card *card = link->card;
	uint32_t done = 0;
	enum pi_err err;

	if (!link->cache_valid || link->cache_generation != card->st.generation ||
	    link->cache_file_generation != card->file.generation || link->cache_opens != card->opens) {
		link->cache_valid = false;
	}
	while (done < count) {
		uint64_t at = start + done;
		uint64_t lba = at / PI_SECTOR_SIZE;
		uint32_t in = (uint32_t)(at % PI_SECTOR_SIZE);
		uint32_t take = PI_SECTOR_SIZE - in;

		if (!link->cache_valid || link->cache_lba != lba) {
			link->cache_valid = false;
			err = pi_card_read(card, lba, link->cache, 1);
			if (err != PI_OK) {
				return err;
			}
			link->cache_lba = lba;
			link->cache_generation = card->st.generation;
			link->cache_file_generation = card->file.generation;
			link->cache_opens = card->opens;
			link->cache_valid = true;
		}
		if (take > count - done) {
			take = count - done;
		}
		memcpy(out + done, link->cache + in, take);
		done += take;
	}
	*length = (uint16_t)(PI_DLINK_ANSWER_HEAD + count);
	return PI_OK;
}

/* The mirror may be read: a card that is open and ready. Otherwise the code to refuse with. */
static uint8_t readable(const struct pi_dlink *link)
{
	const struct pi_card *card = link->card;

	if (!card_open(link)) {
		return PI_DLINK_CARD;
	}
	if (card->st.state == PI_STATE_UPDATING) {
		return PI_DLINK_UPDATING;
	}
	if (card->st.state != PI_STATE_READY) {
		return PI_DLINK_NO_IMAGE;
	}
	return PI_DLINK_OK;
}

static uint8_t info(struct pi_dlink *link, uint8_t *p)
{
	const struct pi_card *card = link->card;
	const struct pi_card_state *st;
	const struct pi_manifest *m = NULL;
	uint8_t flags = 0;

	memset(p, 0, PI_DLINK_INFO_SIZE);
	pi_put16(p, PI_DLINK_VERSION);
	if (!card_open(link)) {
		p[3] = PI_DLINK_INFO_NO_CARD;
		return PI_DLINK_OK;
	}
	st = &card->st;
	p[2] = st->state;
	pi_put32(p + 4, st->generation);
	if (st->state == PI_STATE_READY) {
		m = &card->cur;
		if (st->flags & PI_FLAG_LIST_VALID) {
			flags |= PI_DLINK_INFO_LIST;
			pi_put32(p + 120, st->changed_count);
		}
		if (st->phase == PI_PHASE_TABLE) {
			flags |= PI_DLINK_INFO_PREPARING;
		}
	} else if (st->state == PI_STATE_UPDATING) {
		bool all = (st->flags & PI_FLAG_DIRTY) || !(st->flags & PI_FLAG_HAS_CUR);

		m = &card->neu;
		if (st->phase == PI_PHASE_BLOCKS) {
			pi_put32(p + 188, st->next);
			pi_put32(p + 192, all ? card->neu.block_count : st->changed_count);
		}
	} else if (st->phase == PI_PHASE_TABLE) {
		flags |= PI_DLINK_INFO_PREPARING;
	}
	p[3] = flags;
	if (m != NULL) {
		pi_put32(p + 8, m->block_size);
		pi_put32(p + 12, m->block_count);
		pi_put64(p + 16, m->image_size);
		memcpy(p + 24, m->image_sha256, PI_HASH_SIZE);
		memcpy(p + 56, m->table_sha256, PI_HASH_SIZE);
		memcpy(p + 88, m->version, PI_VERSION_MAX + 1);
	}
	if (st->state != PI_STATE_EMPTY) {
		memcpy(p + 124, st->base_version, PI_VERSION_MAX + 1);
		memcpy(p + 156, st->base_sha256, PI_HASH_SIZE);
	}
	return PI_DLINK_OK;
}

static uint8_t manifest(struct pi_dlink *link, const uint8_t *req, uint8_t *p, uint16_t *length)
{
	struct pi_card *card = link->card;
	uint32_t first = pi_get32(req);
	uint32_t count = pi_get16(req + 4);
	uint8_t code = readable(link);
	uint64_t lba = UINT64_MAX;
	/* The mirror's cache holds the sector: it is a mirror sector no longer. */
	uint8_t *sector = link->cache;

	if (code != PI_DLINK_OK) {
		return code;
	}
	if (first >= card->cur.block_count) {
		return PI_DLINK_OUT_OF_RANGE;
	}
	if (count > card->cur.block_count - first) {
		count = card->cur.block_count - first;
	}
	memset(p, 0, PI_DLINK_ANSWER_HEAD);
	pi_put32(p, card->st.generation);
	pi_put32(p + 4, first);
	pi_put16(p + 8, (uint16_t)count);
	for (uint32_t i = 0; i < count; i++) {
		uint64_t at = (uint64_t)(first + i) * PI_HASH_SIZE;
		uint64_t want = card->layout.slot_lba[card->st.cur_slot] + 1 + at / PI_SECTOR_SIZE;

		if (want != lba) {
			link->cache_valid = false;
			if (pi_card_read(card, want, sector, 1) != PI_OK) {
				return PI_DLINK_CARD;
			}
			lba = want;
		}
		memcpy(p + PI_DLINK_ANSWER_HEAD + i * PI_HASH_SIZE, sector + at % PI_SECTOR_SIZE,
		       PI_HASH_SIZE);
	}
	*length = (uint16_t)(PI_DLINK_ANSWER_HEAD + count * PI_HASH_SIZE);
	return PI_DLINK_OK;
}

static uint8_t changed(struct pi_dlink *link, const uint8_t *req, uint8_t *p, uint16_t *length)
{
	struct pi_card *card = link->card;
	uint32_t first = pi_get32(req);
	uint32_t count = pi_get16(req + 4);
	uint32_t total;
	uint8_t code = readable(link);
	uint64_t lba = UINT64_MAX;
	/* The mirror's cache holds the sector: it is a mirror sector no longer. */
	uint8_t *sector = link->cache;

	if (code != PI_DLINK_OK) {
		return code;
	}
	if (!(card->st.flags & PI_FLAG_LIST_VALID)) {
		return PI_DLINK_NO_LIST;
	}
	total = card->st.changed_count;
	if (first > total || (first == total && total != 0)) {
		return PI_DLINK_OUT_OF_RANGE;
	}
	if (count > total - first) {
		count = total - first;
	}
	memset(p, 0, PI_DLINK_ANSWER_HEAD);
	pi_put32(p, card->st.generation);
	pi_put32(p + 4, total);
	pi_put32(p + 8, first);
	pi_put16(p + 12, (uint16_t)count);
	for (uint32_t i = 0; i < count; i++) {
		uint64_t at = (uint64_t)(first + i) * 4u;
		uint64_t want = card->layout.list_lba + at / PI_SECTOR_SIZE;

		if (want != lba) {
			link->cache_valid = false;
			if (pi_card_read(card, want, sector, 1) != PI_OK) {
				return PI_DLINK_CARD;
			}
			lba = want;
		}
		memcpy(p + PI_DLINK_ANSWER_HEAD + i * 4u, sector + at % PI_SECTOR_SIZE, 4);
	}
	*length = (uint16_t)(PI_DLINK_ANSWER_HEAD + count * 4u);
	return PI_DLINK_OK;
}

static uint8_t read_mirror(struct pi_dlink *link, const uint8_t *req, uint8_t *p, uint16_t *length)
{
	struct pi_card *card = link->card;
	uint32_t block = pi_get32(req);
	uint32_t offset = pi_get32(req + 4);
	uint32_t count = pi_get16(req + 8);
	uint8_t code = readable(link);
	uint64_t start;

	if (code != PI_DLINK_OK) {
		return code;
	}
	if (count == 0 || count > PI_DLINK_READ_MAX) {
		return PI_DLINK_BAD_REQUEST;
	}
	if (block >= card->cur.block_count ||
	    (uint64_t)offset + count > pi_manifest_block_len(&card->cur, block)) {
		return PI_DLINK_OUT_OF_RANGE;
	}
	memset(p, 0, PI_DLINK_ANSWER_HEAD);
	pi_put32(p, card->st.generation);
	pi_put32(p + 4, block);
	pi_put32(p + 8, offset);
	pi_put16(p + 12, (uint16_t)count);
	start = (uint64_t)pi_card_block_lba(card, card->cur.block_size, block) * PI_SECTOR_SIZE + offset;
	return copy_out(link, start, count, p + PI_DLINK_ANSWER_HEAD, length) == PI_OK ? PI_DLINK_OK
										       : PI_DLINK_CARD;
}

/* ------------------------------------------------------------------------------------------- */
/* Pi OS updates: the file area (pi_os.h)                                                       */

static uint8_t file_info(struct pi_dlink *link, uint8_t *p)
{
	struct pi_card *card = link->card;

	memset(p, 0, PI_DLINK_FILE_INFO_SIZE);
	pi_put16(p, PI_DLINK_VERSION);
	if (!card_open(link)) {
		p[3] = PI_DLINK_INFO_NO_CARD;
		return PI_DLINK_OK;
	}
	p[2] = file_state(link);
	pi_put32(p + 4, card->file.generation);
	if (card->file.state == PI_FILE_NONE) {
		return PI_DLINK_OK;
	}
	/* The header's digest and versions are on the card, not in RAM: read into the cache. */
	link->cache_valid = false;
	if (pi_card_file_load(card, link->cache) != PI_OK) {
		return PI_DLINK_CARD;
	}
	if (link->cache[PI_FILE_AT_FROM] == '\0') {
		p[3] = PI_DLINK_FILE_FULL;
	}
	pi_put32(p + 8, card->file.size);
	pi_put32(p + 12, card->file.done);
	p[16] = card->file.result;
	memcpy(p + 20, link->cache + PI_FILE_AT_SHA256, PI_HASH_SIZE);
	memcpy(p + 52, link->cache + PI_FILE_AT_VERSION, PI_VERSION_MAX + 1);
	memcpy(p + 84, link->cache + PI_FILE_AT_FROM, PI_VERSION_MAX + 1);
	return PI_DLINK_OK;
}

static uint8_t file_read(struct pi_dlink *link, const uint8_t *req, uint8_t *p, uint16_t *length)
{
	struct pi_card *card = link->card;
	struct pi_card_file *f;
	uint32_t offset = pi_get32(req);
	uint32_t count = pi_get16(req + 4);
	enum pi_err err;

	if (count == 0 || count > PI_DLINK_READ_MAX) {
		return PI_DLINK_BAD_REQUEST;
	}
	if (!card_open(link)) {
		return PI_DLINK_CARD;
	}
	f = &card->file;
	if (f->state == PI_FILE_DOWNLOADING) {
		return PI_DLINK_UPDATING;
	}
	if (f->state != PI_FILE_READY || !f->offered) {
		return PI_DLINK_NO_IMAGE;
	}
	if (offset >= f->size || count > f->size - offset) {
		return PI_DLINK_OUT_OF_RANGE;
	}
	memset(p, 0, PI_DLINK_ANSWER_HEAD);
	pi_put32(p, f->generation);
	pi_put32(p + 4, offset);
	pi_put16(p + 8, (uint16_t)count);
	pi_put32(p + 12, f->size);
	err = copy_out(link, f->lba * PI_SECTOR_SIZE + offset, count, p + PI_DLINK_ANSWER_HEAD, length);
	if (err == PI_ERR_PENDING) {
		/* Streamed, and not here yet: the window is asked for, and the Pi asks again. */
		return PI_DLINK_PENDING;
	}
	if (err != PI_OK) {
		return PI_DLINK_CARD;
	}
	if (offset + count > f->read) {
		f->read = offset + count;
	}
	return PI_DLINK_OK;
}

/* The answer to RESULT: the file's generation and state, and whether it was kept. */
static void ack(const struct pi_dlink *link, uint8_t *p, uint8_t taken)
{
	bool open = card_open(link);

	memset(p, 0, PI_DLINK_ACK_SIZE);
	pi_put32(p, open ? link->card->file.generation : 0);
	p[4] = open ? file_state(link) : PI_DLINK_FILE_NONE;
	p[5] = taken;
}

/*
 * RESULT: kept with the file, in its header on the card, when it names the generation on the card
 * and that file's version, so that a restart loses nothing. Acknowledged, and not kept, otherwise:
 * a result for a file the card no longer holds.
 */
static uint8_t file_result(struct pi_dlink *link, const struct pi_frame *request, uint8_t *p)
{
	struct pi_card *card = link->card;
	const uint8_t *req = request->payload;
	bool taken;

	/* Any reason n can say fits the frame (PI_DLINK_REASON_MAX). */
	if (request->length < PI_DLINK_RESULT_HEAD ||
	    request->length != PI_DLINK_RESULT_HEAD + req[1] || pi_get16(req + 2) != 0 ||
	    req[0] == PI_OS_NONE || req[0] >= PI_OS_RESULT_COUNT) {
		return PI_DLINK_BAD_REQUEST;
	}
	if (!card_open(link)) {
		return PI_DLINK_CARD;
	}
	taken = card->file.state == PI_FILE_READY && pi_get32(req + 4) == card->file.generation;
	if (taken) {
		link->cache_valid = false;
		if (pi_card_file_load(card, link->cache) != PI_OK) {
			return PI_DLINK_CARD;
		}
		taken = memcmp(link->cache + PI_FILE_AT_VERSION, req + 8, PI_VERSION_MAX + 1) == 0;
	}
	if (taken) {
		char *reason = (char *)link->cache + PI_FILE_AT_REASON;
		/* In the frame it came in, as pi_link.c cleans a message: the receive buffer. */
		uint8_t *text = (uint8_t *)req + PI_DLINK_RESULT_HEAD;
		const uint8_t *zero = memchr(text, 0, req[1]);
		/* Up to a zero in it, if there is one: nothing after it goes onto the card. */
		size_t n = zero != NULL ? (size_t)(zero - text) : req[1];
		size_t keep;

		/*
		 * The Pi's text, as #58 takes a message's: cleaned with pi_rx_clean_text() (UTF-8 stays),
		 * and cut on a character with pi_rx_text_cut(). Then " and \ become '?' for the reports.
		 */
		pi_rx_clean_text(text, n);
		keep = pi_rx_text_cut(text, n, PI_OS_REASON_MAX);
		link->cache[PI_FILE_AT_RESULT] = req[0];
		memset(reason, 0, PI_OS_REASON_MAX);
		memcpy(reason, text, keep);
		pi_os_clean_text(reason, keep);
		if (pi_card_file_store(card, link->cache) != PI_OK) {
			return PI_DLINK_CARD;
		}
	}
	ack(link, p, taken ? 1u : 0u);
	return PI_DLINK_OK;
}

/* The Pi's last status message into the card's record, under the card's lock. */
static void keep_status(struct pi_dlink *link)
{
	if (link->os_waiting) {
		link->card->os = link->os;
		link->os_waiting = false;
	}
}

/*
 * The card was busy for PI_DLINK_CARD_WAIT_MS: ERROR 5, with state and generation 0, as nothing
 * of the card may be read without its lock. The Pi asks again.
 */
static size_t answer_busy(struct pi_dlink *link, uint8_t *tx, const struct pi_rx *rx,
			  const struct pi_frame *request)
{
	uint8_t *p = payload_of(tx);

	link->errors++;
	memset(p, 0, 12);
	p[0] = PI_DLINK_UPDATING;
	p[8] = request->type;
	return seal(tx, PI_DLINK_ERROR, rx, request, 12);
}

/* A delta request's answer, or ERROR. */
static size_t answer_request(struct pi_dlink *link, const struct pi_rx *rx,
			     const struct pi_frame *request, uint8_t *tx)
{
	uint8_t *p = payload_of(tx);
	uint16_t length = 0;
	uint8_t code;
	size_t written;

	if (link->card != NULL) {
		/* Not for longer: READY is low until the answer is armed, and the Pi waits 0.5 s. */
		if (!pi_card_lock_within(link->card, PI_DLINK_CARD_WAIT_MS)) {
			return answer_busy(link, tx, rx, request);
		}
		keep_status(link);
	}
	switch (request->type) {
	case PI_DLINK_INFO:
		code = request->length == 0 ? info(link, p) : PI_DLINK_BAD_REQUEST;
		length = PI_DLINK_INFO_SIZE;
		break;
	case PI_DLINK_MANIFEST:
		code = request->length != 8 || pi_get16(request->payload + 6) != 0 ||
				       pi_get16(request->payload + 4) == 0 ||
				       pi_get16(request->payload + 4) > PI_DLINK_MANIFEST_MAX
			       ? PI_DLINK_BAD_REQUEST
			       : manifest(link, request->payload, p, &length);
		break;
	case PI_DLINK_CHANGED:
		code = request->length != 8 || pi_get16(request->payload + 6) != 0 ||
				       pi_get16(request->payload + 4) == 0 ||
				       pi_get16(request->payload + 4) > PI_DLINK_CHANGED_MAX
			       ? PI_DLINK_BAD_REQUEST
			       : changed(link, request->payload, p, &length);
		break;
	case PI_DLINK_READ:
		code = request->length != 12 || pi_get16(request->payload + 10) != 0
			       ? PI_DLINK_BAD_REQUEST
			       : read_mirror(link, request->payload, p, &length);
		break;
	case PI_DLINK_FILE_INFO:
		code = request->length == 0 ? file_info(link, p) : PI_DLINK_BAD_REQUEST;
		length = PI_DLINK_FILE_INFO_SIZE;
		break;
	case PI_DLINK_FILE_READ:
		code = request->length != 8 || pi_get16(request->payload + 6) != 0
			       ? PI_DLINK_BAD_REQUEST
			       : file_read(link, request->payload, p, &length);
		break;
	case PI_DLINK_RESULT:
		code = file_result(link, request, p);
		length = PI_DLINK_ACK_SIZE;
		break;
	default:
		code = PI_DLINK_UNKNOWN_TYPE;
		break;
	}

	if (code == PI_DLINK_OK) {
		link->answered++;
		written = seal(tx, (uint8_t)(request->type | PI_DLINK_ANSWER), rx, request, length);
	} else if (code == PI_DLINK_PENDING) {
		link->pending++;
		written = answer_busy(link, tx, rx, request);
	} else {
		written = answer_error(link, tx, rx, request, code);
	}
	if (link->card != NULL) {
		pi_card_unlock(link->card);
	}
	return written;
}

size_t pi_dlink_answer(struct pi_dlink *link, const struct pi_rx *rx, enum pi_rx_result result,
		       const struct pi_frame *frame, uint8_t *tx, size_t size)
{
	if (result != PI_RX_DELTA || size < PI_FRAME_SIZE) {
		return pi_rx_status(rx, tx, size);
	}
	return answer_request(link, rx, frame, tx);
}

bool pi_dlink_message(struct pi_dlink *link, const uint8_t *text, size_t length)
{
	struct pi_os_status os;
	bool status = pi_os_status_parse(text, length, &os);

	if (status) {
		link->os = os;
		link->os_waiting = true;
	}
	/* A status kept from before goes too, now that the card may be free (one left by a busy card). */
	if (link->os_waiting && link->card != NULL &&
	    pi_card_lock_within(link->card, PI_DLINK_CARD_WAIT_MS)) {
		keep_status(link);
		pi_card_unlock(link->card);
	}
	return status;
}
