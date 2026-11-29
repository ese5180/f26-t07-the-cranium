/* Our own record of a crash: see crash_record.h. */

#include "crash_record.h"

#include <stddef.h>
#include <stdio.h>
#include <string.h>

/* The words of the record as they lie in RAM: 15, the second holding format, reason and check. */
#define RECORD_WORDS     (sizeof(struct crash_record) / sizeof(uint32_t))
#define FORMAT_AND_REASON 0x0000ffffu
/* The JSON's ten words, pc to the last frame, lie one after the other at the record's end. */
#define FIRST_WORD        (offsetof(struct crash_record, pc) / sizeof(uint32_t))

_Static_assert(sizeof(struct crash_record) == 60, "the record must fill its 60 bytes");
_Static_assert(offsetof(struct crash_record, pc) + CRASH_RECORD_WORDS * sizeof(uint32_t) ==
		       sizeof(struct crash_record),
	       "pc to the last frame must be the record's last ten words");

bool crash_is_call(uint32_t before)
{
	uint16_t first = (uint16_t)before;
	uint16_t second = (uint16_t)(before >> 16);

	/* BL: 11110 S imm10, then 11 J1 1 J2 imm11. */
	if ((first & 0xf800u) == 0xf000u && (second & 0xd000u) == 0xd000u) {
		return true;
	}
	/* BLX Rm: 0100 0111 1 Rm 000, the halfword right before the return address. */
	return (second & 0xff87u) == 0x4780u;
}

enum crash_reason crash_reason_of(unsigned int zephyr_reason, uint32_t vector, uint32_t cfsr,
				  bool asserted)
{
	if (zephyr_reason == CRASH_ZEPHYR_STACK_CHK_FAIL ||
	    zephyr_reason == CRASH_ZEPHYR_ARM_USAGE_STACKOVF || (cfsr & CRASH_CFSR_STKOF)) {
		return CRASH_STACK_OVERFLOW;
	}
	if (asserted) {
		return CRASH_ASSERT;
	}
	if (zephyr_reason == CRASH_ZEPHYR_KERNEL_PANIC || zephyr_reason == CRASH_ZEPHYR_KERNEL_OOPS) {
		return CRASH_PANIC;
	}
	/* Zephyr's class of a CPU fault, which it read from the status registers before it cleared them. */
	if (zephyr_reason >= CRASH_ZEPHYR_ARM_MEM && zephyr_reason < CRASH_ZEPHYR_ARM_BUS) {
		return CRASH_MEMMANAGE;
	}
	if (zephyr_reason >= CRASH_ZEPHYR_ARM_BUS && zephyr_reason < CRASH_ZEPHYR_ARM_USAGE) {
		return CRASH_BUSFAULT;
	}
	if (zephyr_reason >= CRASH_ZEPHYR_ARM_USAGE && zephyr_reason < CRASH_ZEPHYR_ARM_SECURE) {
		return CRASH_USAGEFAULT;
	}
	if (zephyr_reason >= CRASH_ZEPHYR_ARM_SECURE && zephyr_reason < CRASH_ZEPHYR_ARM_END) {
		return CRASH_SECUREFAULT;
	}
	/* No class: the exception that is handled. */
	switch (vector) {
	case CRASH_VECTOR_NMI:
		return CRASH_NMI;
	case CRASH_VECTOR_HARDFAULT:
		return CRASH_HARDFAULT;
	case CRASH_VECTOR_MEMMANAGE:
		return CRASH_MEMMANAGE;
	case CRASH_VECTOR_BUSFAULT:
		return CRASH_BUSFAULT;
	case CRASH_VECTOR_USAGEFAULT:
		return CRASH_USAGEFAULT;
	case CRASH_VECTOR_SECUREFAULT:
		return CRASH_SECUREFAULT;
	default:
		return CRASH_UNKNOWN;
	}
}

uint32_t crash_frame_at(uint32_t exc_return, uint32_t psp, uint32_t msp, uint32_t ram_start,
			uint32_t ram_end)
{
	uint32_t at = (exc_return & CRASH_EXC_RETURN_SPSEL) ? psp : msp;

	/* Written so that no sum can wrap: a stack pointer near the top of the address space is no frame. */
	if (ram_end < ram_start || ram_end - ram_start < CRASH_FRAME_WORDS * 4 || at < ram_start ||
	    at > ram_end - CRASH_FRAME_WORDS * 4 || (at & 3u) != 0) {
		return 0;
	}
	return at;
}

void crash_input_frame(struct crash_input *input, const struct crash_esf *esf, uint32_t at,
		       const uint32_t *frame, uint32_t ram_end)
{
	uint32_t sp;

	input->pc = esf->pc;
	input->lr = esf->lr;
	input->psr = esf->xpsr;
	/* r0, r1, r2, r3, r12, lr, pc, xpsr: the frame Zephyr copied, or not the frame. */
	if (at == 0 || frame == NULL || frame[5] != esf->lr || frame[6] != esf->pc) {
		return;
	}
	input->psr = frame[7];
	/* The stack pointer before the exception, as the Memfault SDK works it out. */
	sp = at + CRASH_FRAME_WORDS * 4;
	if ((esf->exc_return & CRASH_EXC_RETURN_FTYPE) == 0) {
		sp += CRASH_FRAME_FP_BYTES;
	}
	if (frame[7] & CRASH_XPSR_ALIGNED) {
		sp += 4;
	}
	input->sp = sp;
	/* At most CRASH_RECORD_SCAN_WORDS of it, from sp up (crash_record_fill()). */
	if (sp < ram_end) {
		input->stack = frame + (sp - at) / 4;
		input->stack_words = (ram_end - sp) / 4;
	}
}

void crash_input_tfm(struct crash_input *input, uint32_t *vector, uint32_t vectactive, uint32_t cfsr,
		     uint32_t sfsr, uint32_t mmfar, uint32_t bfar, uint32_t sfar)
{
	*vector = vectactive & CRASH_IPSR_VECTOR;
	input->mmfar = mmfar;
	input->bfar = bfar;
	input->sfar = sfar;
	/* A SecureFault's own status register; any other fault TF-M passes on has its CFSR. */
	input->cfsr = *vector == CRASH_VECTOR_SECUREFAULT ? sfsr : cfsr;
}

static bool is_return_address(const struct crash_input *input, uint32_t word)
{
	uint32_t address = word & ~1u;

	/* Thumb code only, and a call before it. */
	if ((word & 1u) == 0 || address < input->code_start + 4 || address >= input->code_end ||
	    input->code_before == NULL) {
		return false;
	}
	return crash_is_call(input->code_before(address));
}

void crash_record_fill(struct crash_record *record, const struct crash_input *input)
{
	size_t found = 0;
	size_t words = input->stack_words < CRASH_RECORD_SCAN_WORDS ? input->stack_words
								     : CRASH_RECORD_SCAN_WORDS;

	memset(record, 0, sizeof(*record));
	record->magic = CRASH_RECORD_MAGIC;
	record->format = CRASH_RECORD_FORMAT;
	record->reason = input->reason < CRASH_REASONS ? (uint8_t)input->reason : CRASH_UNKNOWN;
	record->version = input->version;
	record->boot = input->boot;
	record->pc = input->pc;
	/* An assert's own pc is the same for every one: where it was called from says which it was. */
	if (input->reason == CRASH_ASSERT && input->assert_site != 0) {
		record->pc = input->assert_site & ~1u;
	}
	record->lr = input->lr;
	record->sp = input->sp;
	record->psr = input->psr;
	record->cfsr = input->cfsr;
	if (record->reason == CRASH_SECUREFAULT) {
		/* cfsr is SFSR here, whose bits mean other things. */
		if (input->cfsr & CRASH_SFSR_SFARVALID) {
			record->far = input->sfar;
		}
	} else if (input->cfsr & CRASH_CFSR_MMARVALID) {
		record->far = input->mmfar;
	} else if (input->cfsr & CRASH_CFSR_BFARVALID) {
		record->far = input->bfar;
	}

	for (size_t i = 0; i < words && input->stack != NULL && found < CRASH_RECORD_FRAMES; i++) {
		uint32_t word = input->stack[i];

		if (word != input->lr && is_return_address(input, word) &&
		    (found == 0 || record->frames[found - 1] != word)) {
			record->frames[found++] = word;
		}
	}

	record->check = crash_record_check(record);
}

uint16_t crash_record_check(const struct crash_record *record)
{
	const uint32_t *words = (const uint32_t *)record;
	uint32_t sum = 0x5a5a5a5au;

	/* Each word rotated in: any one bit that changes, changes one bit of the check. */
	for (size_t i = 0; i < RECORD_WORDS; i++) {
		uint32_t word = i == 1 ? (words[i] & FORMAT_AND_REASON) : words[i];

		sum = ((sum << 5) | (sum >> 27)) ^ word;
	}
	return (uint16_t)(sum ^ (sum >> 16));
}

bool crash_record_valid(const struct crash_record *record)
{
	return record->magic == CRASH_RECORD_MAGIC && record->format == CRASH_RECORD_FORMAT &&
	       record->reason < CRASH_REASONS && record->check == crash_record_check(record);
}

bool crash_record_take(struct crash_record *record, const struct crash_input *input)
{
	if (crash_record_valid(record) && !record->sent) {
		if (record->lost < UINT8_MAX) {
			record->lost++;
			record->check = crash_record_check(record);
		}
		return false;
	}
	crash_record_fill(record, input);
	return true;
}

bool crash_record_sent(struct crash_record *record)
{
	if (!crash_record_valid(record) || record->sent) {
		return false;
	}
	record->sent = 1;
	record->check = crash_record_check(record);
	return true;
}

bool crash_record_number(struct crash_record *record, uint32_t boot)
{
	if (boot == 0 || !crash_record_valid(record) || record->boot != 0) {
		return false;
	}
	record->boot = boot;
	record->check = crash_record_check(record);
	return true;
}

int crash_record_json(const struct crash_record *record, char *buf, size_t len)
{
	const uint32_t *words = (const uint32_t *)record + FIRST_WORD;
	/*
	 * "lost" every time, 0 too: AWS IoT merges a shadow update key by key, so a "lost" left out would keep
	 * the count of the record before this one in the shadow.
	 */
	int used = snprintf(buf, len, "{\"crash\":{\"f\":%u,\"boot\":%lu,\"v\":%lu,\"why\":%u,\"lost\":%u,",
			    (unsigned int)record->format, (unsigned long)record->boot,
			    (unsigned long)record->version, (unsigned int)record->reason,
			    (unsigned int)record->lost);

	if (used > 0 && (size_t)used < len) {
		used += snprintf(buf + used, len - (size_t)used, "\"r\":[");
	}

	for (size_t i = 0; i < CRASH_RECORD_WORDS && used > 0 && (size_t)used < len; i++) {
		used += snprintf(buf + used, len - (size_t)used, i == 0 ? "%lu" : ",%lu",
				 (unsigned long)words[i]);
	}
	if (used > 0 && (size_t)used < len) {
		used += snprintf(buf + used, len - (size_t)used, "]}}");
	}
	return (used > 0 && (size_t)used < len) ? used : -1;
}
