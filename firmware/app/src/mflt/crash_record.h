/*
 * Our own record of a crash, from 1.22.0 (docs/memfault.md, "Our own crash record and heartbeat"):
 * stage 3 of our own Memfault (docs/own-observability.md). Memfault's coredump stays as it is; this
 * is the part of it that the console's own Issues need, in a format of this firmware's, so that it
 * does not depend on the SDK's.
 *
 * On a fault, src/mflt/mflt.c fills one of these in the 56 bytes of RAM that outlive the reset
 * (CRASH_RECORD in the board's overlay, after Memfault's coredump). After the restart the diary's
 * report sends it to the shadow as "crash", on every connection: the cloud makes one event of a
 * crash it has not seen, by its boot number. Nothing here reads a register or any memory; the caller
 * hands it what it read, so all of it runs on the build machine too (tests/host/test_crash_record.c).
 */

#ifndef CRASH_RECORD_H_
#define CRASH_RECORD_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* "CRSH". */
#define CRASH_RECORD_MAGIC  0x48535243u
#define CRASH_RECORD_FORMAT 1
/* The return addresses kept from the stack, outer callers after inner ones. */
#define CRASH_RECORD_FRAMES 4
/* The most words of the stack looked at, from the stack pointer up. */
#define CRASH_RECORD_SCAN_WORDS 64
/* The longest {"crash":{...}}, every number at its largest, with its NUL. */
#define CRASH_RECORD_JSON_MAX 179
/* The words of the record from pc on, as the JSON lists them: pc, lr, sp, psr, cfsr, far, frames. */
#define CRASH_RECORD_WORDS 10

/*
 * Why it crashed. The number is what goes to the cloud, which has the same list
 * (cloud/api/src/lib/crash.mjs CRASH_REASONS): never renumber one, add new ones at the end.
 */
enum crash_reason {
	CRASH_UNKNOWN = 0,
	CRASH_HARDFAULT = 1,
	CRASH_MEMMANAGE = 2,
	CRASH_BUSFAULT = 3,
	CRASH_USAGEFAULT = 4,
	CRASH_ASSERT = 5,
	CRASH_PANIC = 6,
	CRASH_WATCHDOG = 7,
	CRASH_STACK_OVERFLOW = 8,
	CRASH_NMI = 9,
	CRASH_OUT_OF_MEMORY = 10,
	CRASH_REASONS,
};

/* 56 bytes, the size of its region: every image from 1.22.0 has the same layout there. */
struct crash_record {
	uint32_t magic;
	uint8_t format;
	uint8_t reason;
	/* crash_record_check() of the rest. */
	uint16_t check;
	/* The image that crashed: major << 24 | minor << 16 | revision << 8 | build. */
	uint32_t version;
	/* The boot diary's count of the boot that crashed: which crash this is. */
	uint32_t boot;
	uint32_t pc;
	uint32_t lr;
	uint32_t sp;
	uint32_t psr;
	/* The Configurable Fault Status Register, and MMFAR or BFAR when CFSR says it holds one, else 0. */
	uint32_t cfsr;
	uint32_t far;
	/* Return addresses found on the stack, with their Thumb bit; 0 where none was found. */
	uint32_t frames[CRASH_RECORD_FRAMES];
};

/* What the fault handler read, for crash_record_fill(). */
struct crash_input {
	enum crash_reason reason;
	uint32_t version;
	uint32_t boot;
	uint32_t pc;
	uint32_t lr;
	/* The stack pointer before the exception, and the words from there up that may be read. */
	uint32_t sp;
	const uint32_t *stack;
	size_t stack_words;
	uint32_t psr;
	uint32_t cfsr;
	uint32_t mmfar;
	uint32_t bfar;
	/* Where the image's code is: a return address is in [code_start, code_end). */
	uint32_t code_start;
	uint32_t code_end;
	/*
	 * The two halfwords before a return address in the code, the one at address - 4 in the low
	 * half: crash_is_call() tells whether they are a call. Only asked for an address in the code.
	 */
	uint32_t (*code_before)(uint32_t address);
};

/* CFSR bits that say MMFAR and BFAR hold the address of the fault. */
#define CRASH_CFSR_MMARVALID (1u << 7)
#define CRASH_CFSR_BFARVALID (1u << 15)

/*
 * Whether the halfwords before a return address (crash_input.code_before()) end in a call: a BL, or
 * a BLX of a register. A word on the stack that points just after a call is taken as a return
 * address; any other word that happens to point into the code is not.
 */
bool crash_is_call(uint32_t before);

/* Fill in a record, its check last. Return addresses equal to lr are left out: lr has it. */
void crash_record_fill(struct crash_record *record, const struct crash_input *input);

/* The check of a record, over all of it but the check itself. */
uint16_t crash_record_check(const struct crash_record *record);

/* Whether what is in the region is a record of this format, whole. */
bool crash_record_valid(const struct crash_record *record);

/*
 * The record as {"crash":{"f":1,"boot":12,"v":18219008,"why":4,"r":[pc,lr,sp,psr,cfsr,far,f0,f1,f2,f3]}},
 * for the shadow: its format, the boot that crashed, the version as one number (major << 24 | minor << 16
 * | revision << 8 | build), the reason's number and the ten words from pc on, in decimal, a frame
 * that was not found as 0. Numbers keep it short in flash and on the wire; the cloud turns them back
 * into words and hex. Returns its length, or -1 if it does not fit.
 */
int crash_record_json(const struct crash_record *record, char *buf, size_t len);

#endif /* CRASH_RECORD_H_ */
