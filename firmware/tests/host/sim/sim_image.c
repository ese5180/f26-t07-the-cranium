/*
 * SHA-256 (FIPS 180-4) and test images laid out as imgtool signs them, for the board simulator.
 */

#include <stdio.h>
#include <string.h>

#include "sim.h"

/* ---- SHA-256 ------------------------------------------------------------------------------ */

static const uint32_t round_constants[64] = {
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
};

static uint32_t rotate(uint32_t value, int bits)
{
	return (value >> bits) | (value << (32 - bits));
}

static void compress(uint32_t state[8], const uint8_t block[64])
{
	uint32_t w[64];
	uint32_t a = state[0], b = state[1], c = state[2], d = state[3];
	uint32_t e = state[4], f = state[5], g = state[6], h = state[7];

	for (int i = 0; i < 16; i++) {
		w[i] = (uint32_t)block[i * 4] << 24 | (uint32_t)block[i * 4 + 1] << 16 |
		       (uint32_t)block[i * 4 + 2] << 8 | block[i * 4 + 3];
	}
	for (int i = 16; i < 64; i++) {
		uint32_t s0 = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >> 3);
		uint32_t s1 = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >> 10);

		w[i] = w[i - 16] + s0 + w[i - 7] + s1;
	}

	for (int i = 0; i < 64; i++) {
		uint32_t t1 = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) +
			      round_constants[i] + w[i];
		uint32_t t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));

		h = g;
		g = f;
		f = e;
		e = d + t1;
		d = c;
		c = b;
		b = a;
		a = t1 + t2;
	}

	state[0] += a;
	state[1] += b;
	state[2] += c;
	state[3] += d;
	state[4] += e;
	state[5] += f;
	state[6] += g;
	state[7] += h;
}

void sim_sha256_init(struct sim_sha256 *context)
{
	static const uint32_t initial[8] = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
					     0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 };

	memcpy(context->state, initial, sizeof(initial));
	context->length = 0;
	context->used = 0;
}

void sim_sha256_update(struct sim_sha256 *context, const uint8_t *data, size_t length)
{
	context->length += length;
	while (length > 0) {
		size_t take = sizeof(context->block) - context->used;

		if (take > length) {
			take = length;
		}
		memcpy(context->block + context->used, data, take);
		context->used += take;
		data += take;
		length -= take;
		if (context->used == sizeof(context->block)) {
			compress(context->state, context->block);
			context->used = 0;
		}
	}
}

void sim_sha256_final(struct sim_sha256 *context, uint8_t digest[SIM_SHA256_SIZE])
{
	uint64_t bits = context->length * 8;
	uint8_t pad = 0x80;

	sim_sha256_update(context, &pad, 1);
	pad = 0;
	while (context->used != 56) {
		sim_sha256_update(context, &pad, 1);
	}
	for (int i = 7; i >= 0; i--) {
		uint8_t byte = (uint8_t)(bits >> (i * 8));

		sim_sha256_update(context, &byte, 1);
	}

	for (int i = 0; i < 8; i++) {
		digest[i * 4] = (uint8_t)(context->state[i] >> 24);
		digest[i * 4 + 1] = (uint8_t)(context->state[i] >> 16);
		digest[i * 4 + 2] = (uint8_t)(context->state[i] >> 8);
		digest[i * 4 + 3] = (uint8_t)context->state[i];
	}
}

void sim_sha256(const uint8_t *data, size_t length, uint8_t digest[SIM_SHA256_SIZE])
{
	struct sim_sha256 context;

	sim_sha256_init(&context);
	sim_sha256_update(&context, data, length);
	sim_sha256_final(&context, digest);
}

/* ---- images ------------------------------------------------------------------------------- */

/* MCUboot's (bootutil/image.h), as imgtool writes them for this board. */
#define IMAGE_MAGIC       0x96f3b83dU
#define HEADER_SIZE       0x200
#define PROT_TLV_MAGIC    0x6908
#define TLV_MAGIC         0x6907
#define TLV_KEYHASH       0x01
#define TLV_SHA256        0x10
#define TLV_ECDSA_SIG     0x22
#define TLV_BOARD         0xa1
#define TLV_LAYOUT        0xa2
#define SIGNATURE_SIZE    72

static void put16(uint8_t *at, uint16_t value)
{
	at[0] = (uint8_t)value;
	at[1] = (uint8_t)(value >> 8);
}

static void put32(uint8_t *at, uint32_t value)
{
	put16(at, (uint16_t)value);
	put16(at + 2, (uint16_t)(value >> 16));
}

static uint16_t get16(const uint8_t *at)
{
	return (uint16_t)(at[0] | at[1] << 8);
}

static uint32_t get32(const uint8_t *at)
{
	return get16(at) | (uint32_t)get16(at + 2) << 16;
}

static size_t put_tlv(uint8_t *at, uint16_t type, const void *value, uint16_t length)
{
	put16(at, type);
	put16(at + 2, length);
	memcpy(at + 4, value, length);
	return 4 + (size_t)length;
}

size_t sim_image_build(const struct sim_image_spec *spec, uint8_t *out, size_t max,
		       uint8_t hash_tlv[SIM_SHA256_SIZE])
{
	uint8_t protected_area[64];
	size_t protected_size = 0;
	char layout[12];
	uint8_t filler[SIGNATURE_SIZE];
	size_t at;
	size_t tlv_start;

	if (!spec->legacy) {
		size_t board_length = strlen(spec->board);

		if (board_length == 0 || board_length > 16) {
			return 0;
		}
		(void)snprintf(layout, sizeof(layout), "%u", (unsigned int)spec->layout);
		protected_size = 4;
		protected_size += put_tlv(protected_area + protected_size, TLV_BOARD, spec->board,
					  (uint16_t)board_length);
		protected_size += put_tlv(protected_area + protected_size, TLV_LAYOUT, layout,
					  (uint16_t)strlen(layout));
		put16(protected_area, PROT_TLV_MAGIC);
		put16(protected_area + 2, (uint16_t)protected_size);
	}

	/* Header, body, protected area, then the TLV area: KEYHASH, SHA256, ECDSA_SIG. */
	if ((size_t)HEADER_SIZE + spec->body_size + protected_size + 4 + 36 + 36 + 4 + SIGNATURE_SIZE >
	    max) {
		return 0;
	}

	memset(out, 0, HEADER_SIZE);
	put32(out, IMAGE_MAGIC);
	put32(out + 4, 0);
	put16(out + 8, HEADER_SIZE);
	put16(out + 10, (uint16_t)protected_size);
	put32(out + 12, spec->body_size);
	put32(out + 16, 0);
	out[20] = spec->version.major;
	out[21] = spec->version.minor;
	put16(out + 22, spec->version.revision);
	put32(out + 24, spec->version.build);

	/* The code: a pattern that differs from version to version. */
	for (uint32_t i = 0; i < spec->body_size; i++) {
		out[HEADER_SIZE + i] = (uint8_t)(i * 31u + spec->version.major * 7u +
						 spec->version.minor * 13u + spec->version.revision * 17u +
						 spec->version.build * 3u);
	}

	at = HEADER_SIZE + spec->body_size;
	memcpy(out + at, protected_area, protected_size);
	at += protected_size;
	sim_sha256(out, at, hash_tlv);

	tlv_start = at;
	at += 4;
	memset(filler, 0, sizeof(filler));
	at += put_tlv(out + at, TLV_KEYHASH, filler, 32);
	if (spec->bad_hash) {
		uint8_t wrong[SIM_SHA256_SIZE];

		memcpy(wrong, hash_tlv, sizeof(wrong));
		wrong[0] ^= 0xff;
		at += put_tlv(out + at, TLV_SHA256, wrong, SIM_SHA256_SIZE);
	} else {
		at += put_tlv(out + at, TLV_SHA256, hash_tlv, SIM_SHA256_SIZE);
	}
	/* A signature's place and size. No key ever made it, and nothing here checks it. */
	memset(filler, 0x5a, sizeof(filler));
	at += put_tlv(out + at, TLV_ECDSA_SIG, filler, SIGNATURE_SIZE);
	put16(out + tlv_start, TLV_MAGIC);
	put16(out + tlv_start + 2, (uint16_t)(at - tlv_start));
	return at;
}

bool sim_image_inspect(const uint8_t *slot, size_t slot_size, struct sim_image_info *info)
{
	uint16_t header_size;
	uint16_t protected_size;
	uint32_t body_size;
	uint64_t tlv_at;
	uint16_t tlv_size;
	uint8_t digest[SIM_SHA256_SIZE];
	bool found_hash = false;

	memset(info, 0, sizeof(*info));
	if (slot_size < 32 || get32(slot) != IMAGE_MAGIC) {
		return false;
	}

	header_size = get16(slot + 8);
	protected_size = get16(slot + 10);
	body_size = get32(slot + 12);
	info->version.major = slot[20];
	info->version.minor = slot[21];
	info->version.revision = get16(slot + 22);
	info->version.build = get32(slot + 24);

	tlv_at = (uint64_t)header_size + body_size + protected_size;
	if (header_size < 32 || tlv_at + 4 > slot_size || get16(slot + tlv_at) != TLV_MAGIC) {
		return false;
	}
	tlv_size = get16(slot + tlv_at + 2);
	if (tlv_size < 4 || tlv_at + tlv_size > slot_size) {
		return false;
	}
	info->total_size = (uint32_t)(tlv_at + tlv_size);

	for (uint64_t at = tlv_at + 4; at + 4 <= tlv_at + tlv_size;) {
		uint16_t type = get16(slot + at);
		uint16_t length = get16(slot + at + 2);

		if (at + 4 + length > tlv_at + tlv_size) {
			return false;
		}
		if (type == TLV_SHA256 && length == SIM_SHA256_SIZE) {
			memcpy(info->hash_tlv, slot + at + 4, SIM_SHA256_SIZE);
			found_hash = true;
		}
		at += 4 + (uint64_t)length;
	}

	sim_sha256(slot, (size_t)tlv_at, digest);
	info->hash_ok = found_hash && memcmp(digest, info->hash_tlv, SIM_SHA256_SIZE) == 0;
	return true;
}

const char *sim_version_text(const struct fw_version *version)
{
	static char text[4][FW_VERSION_STRING_MAX];
	static int next;
	char *out = text[next];

	next = (next + 1) % 4;
	(void)fw_version_to_string(version, out, FW_VERSION_STRING_MAX);
	return out;
}
