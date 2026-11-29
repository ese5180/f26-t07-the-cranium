/*
 * Our own record of a crash, from 1.22.0 (docs/memfault.md, "Our own crash record and heartbeat"):
 * stage 3 of our own diagnostics (docs/own-observability.md), in a format of this firmware's and with
 * no Memfault code in it or under it.
 *
 * On a fault, src/own/own_crash.c, from Zephyr's fatal error hook (k_sys_fatal_error_handler()), fills
 * one of these in the 60 bytes of RAM that outlive the reset (CRASH_RECORD in the board's overlay) and
 * restarts the board. After the restart the diary's report sends it to the shadow as "crash", on every
 * connection: the cloud makes one event of a crash it has not seen, by its boot, version and pc. A record
 * the cloud has not acknowledged yet is kept: a later crash only counts itself in it as lost, so the first
 * crash of a loop before the board reaches the cloud is the one that gets there. Nothing here reads a
 * register or any memory; the caller hands it what it read, so all of it runs on the build machine too
 * (tests/host/test_crash_record.c).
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
/* The longest {"crash":{...}}, every number at its largest, "lost" too, with its NUL. */
#define CRASH_RECORD_JSON_MAX 190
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
	/*
	 * 7 and 10 are not used: a watchdog reset and running out of memory reach no fault handler of
	 * this firmware's (the diary's reset cause shows a watchdog). Never give them another meaning.
	 */
	CRASH_STACK_OVERFLOW = 8,
	CRASH_NMI = 9,
	/*
	 * A SecureFault, which TF-M takes first and passes on: a non-secure access of secure memory or a
	 * wrong call into it. Its record holds SFSR and SFAR in place of CFSR and the fault address.
	 */
	CRASH_SECUREFAULT = 11,
	CRASH_REASONS = 12,
};

/* 60 bytes, the size of its region: every image from 1.22.0 has the same layout there. */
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
	/* Whether AWS IoT has acknowledged the record (crash_record_sent()): only then may a crash replace it. */
	uint8_t sent;
	/* The crashes after it that found it not yet sent, and so were not recorded: at most 255. */
	uint8_t lost;
	uint16_t spare;
	uint32_t pc;
	uint32_t lr;
	uint32_t sp;
	uint32_t psr;
	/*
	 * The Configurable Fault Status Register, and MMFAR or BFAR when CFSR says it holds one, else 0. For a
	 * SecureFault, SFSR and SFAR when SFSR says it holds one.
	 */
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
	/*
	 * A failed __ASSERT(): where it called assert_post_action() from (its return address), which the
	 * record keeps as its pc. The pc of the exception is inside assert_post_action(), the same for
	 * every assert. 0 when there is none.
	 */
	uint32_t assert_site;
	/* The stack pointer before the exception, and the words from there up that may be read. */
	uint32_t sp;
	const uint32_t *stack;
	size_t stack_words;
	uint32_t psr;
	/*
	 * The status registers as the fault came in, before Zephyr's fault handlers cleared them
	 * (own_crash.c's __wrap_z_arm_fault()), or as TF-M kept them (crash_input_tfm()). For a SecureFault,
	 * cfsr is SFSR.
	 */
	uint32_t cfsr;
	uint32_t mmfar;
	uint32_t bfar;
	uint32_t sfar;
	/* Where the image's code is: a return address is in [code_start, code_end). */
	uint32_t code_start;
	uint32_t code_end;
	/*
	 * The two halfwords before a return address in the code, the one at address - 4 in the low
	 * half: crash_is_call() tells whether they are a call. Only asked for an address in the code.
	 */
	uint32_t (*code_before)(uint32_t address);
};

/* CFSR bits that say MMFAR and BFAR hold the address of the fault, and SFSR's that SFAR does. */
#define CRASH_CFSR_MMARVALID (1u << 7)
#define CRASH_CFSR_BFARVALID (1u << 15)
#define CRASH_SFSR_SFARVALID (1u << 6)

/* The usage fault of a stack that ran into its limit register (UFSR STKOF). */
#define CRASH_CFSR_STKOF (1u << 20)

/*
 * Zephyr's reasons for a fatal error (K_ERR_* in <zephyr/fatal_types.h>), the ones that say more than the
 * exception does: own_crash.c checks that they are Zephyr's numbers.
 */
#define CRASH_ZEPHYR_STACK_CHK_FAIL 2
#define CRASH_ZEPHYR_KERNEL_OOPS    3
#define CRASH_ZEPHYR_KERNEL_PANIC   4
/*
 * Zephyr's classes of a CPU fault (enum k_fatal_error_reason_arch in <zephyr/arch/arm/arch.h>), each from
 * its first number to the next class's: memory protection, bus, usage, then secure faults. Zephyr works
 * the class out from CFSR (or from TF-M's copy of it) before it clears it, and passes it on both paths.
 */
#define CRASH_ZEPHYR_ARM_MEM            16
#define CRASH_ZEPHYR_ARM_BUS            22
#define CRASH_ZEPHYR_ARM_USAGE          29
#define CRASH_ZEPHYR_ARM_USAGE_STACKOVF 32
#define CRASH_ZEPHYR_ARM_SECURE         37
#define CRASH_ZEPHYR_ARM_END            45

/* The exceptions, by their number in IPSR (its low 9 bits) while the fault is handled. */
#define CRASH_IPSR_VECTOR       0x1ffu
#define CRASH_VECTOR_NMI        2
#define CRASH_VECTOR_HARDFAULT  3
#define CRASH_VECTOR_MEMMANAGE  4
#define CRASH_VECTOR_BUSFAULT   5
#define CRASH_VECTOR_USAGEFAULT 6
#define CRASH_VECTOR_SECUREFAULT 7

/*
 * Why it crashed, from what the fatal error hook has: Zephyr's reason, the exception being handled
 * (IPSR, or TF-M's copy of it), CFSR, and whether a failed __ASSERT() asked for it (own_crash.c's
 * assert_post_action()). A stack overflow and an assert first, then k_panic() and k_oops(), then the
 * class of the fault in Zephyr's reason, and only for a fault that has none (an NMI, a hard fault on a
 * vector read) the exception: a fault that escalated to a hard fault keeps its class.
 */
enum crash_reason crash_reason_of(unsigned int zephyr_reason, uint32_t vector, uint32_t cfsr,
				  bool asserted);

/*
 * The frame an exception stacks: r0, r1, r2, r3, r12, lr, pc, xPSR. EXC_RETURN says whether it is on
 * the process stack (SPSEL, a thread) or the main stack (an interrupt), and whether the FP registers
 * follow it (FType 0: s0 to s15, FPSCR and a reserved word). xPSR bit 9 says the exception added a
 * word to align the stack.
 */
#define CRASH_FRAME_WORDS      8
#define CRASH_EXC_RETURN_SPSEL (1u << 2)
#define CRASH_EXC_RETURN_FTYPE (1u << 4)
#define CRASH_FRAME_FP_BYTES   0x48u
#define CRASH_XPSR_ALIGNED     (1u << 9)

/* The registers Zephyr hands the fatal error hook a copy of (its struct arch_esf), and EXC_RETURN. */
struct crash_esf {
	uint32_t pc;
	uint32_t lr;
	uint32_t xpsr;
	uint32_t exc_return;
};

/*
 * Where the frame of the exception is, on the stack EXC_RETURN names: psp or msp, when the whole
 * frame lies aligned in the RAM [ram_start, ram_end) a stack can be in. 0 when it does not.
 */
uint32_t crash_frame_at(uint32_t exc_return, uint32_t psp, uint32_t msp, uint32_t ram_start,
			uint32_t ram_end);

/*
 * The registers into input: pc and lr from Zephyr's copy, and, when the frame at `at` (found by
 * crash_frame_at(); `frame` points at its words, readable up to ram_end) has the copy's lr and pc,
 * the stack pointer before the exception, the xPSR as stacked, and the stack from there for
 * crash_record_fill() to look through. Zephyr's copy rewrites the IPSR bits of its xPSR, so its
 * xPSR is taken only when the frame is not found.
 */
void crash_input_frame(struct crash_input *input, const struct crash_esf *esf, uint32_t at,
		       const uint32_t *frame, uint32_t ram_end);

/*
 * A fault that TF-M took first and passed on (CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING: a bus fault, a
 * SecureFault, the SPU's interrupt): the status registers from its copy, which the non-secure reads do
 * not see, in place of what input has. vector is the exception TF-M handled; for a SecureFault, input's
 * cfsr is SFSR and its address SFAR.
 */
void crash_input_tfm(struct crash_input *input, uint32_t *vector, uint32_t vectactive, uint32_t cfsr,
		     uint32_t sfsr, uint32_t mmfar, uint32_t bfar, uint32_t sfar);

/*
 * Whether the halfwords before a return address (crash_input.code_before()) end in a call: a BL, or
 * a BLX of a register. A word on the stack that points just after a call is taken as a return
 * address; any other word that happens to point into the code is not.
 */
bool crash_is_call(uint32_t before);

/*
 * Fill in a record, its check last. Return addresses equal to lr are left out: lr has it. An assert's
 * pc is where it was called from (crash_input.assert_site).
 */
void crash_record_fill(struct crash_record *record, const struct crash_input *input);

/*
 * The fatal error hook, for a crash: fills the record, or, while it holds one that AWS IoT has not
 * acknowledged, only counts the new crash in it as lost (at most 255). Returns whether it filled it.
 */
bool crash_record_take(struct crash_record *record, const struct crash_input *input);

/* AWS IoT has acknowledged the record: the next crash may take its place. Whether it was not yet so. */
bool crash_record_sent(struct crash_record *record);

/*
 * A crash before main() began the boot diary has boot 0: that boot was never counted. The next boot's
 * diary counts it and gives the record its number with this. Returns whether the record was one
 * with no number and now has `boot`; a record with a number, or none, is left alone.
 */
bool crash_record_number(struct crash_record *record, uint32_t boot);

/* The check of a record, over all of it but the check itself. */
uint16_t crash_record_check(const struct crash_record *record);

/* Whether what is in the region is a record of this format, whole. */
bool crash_record_valid(const struct crash_record *record);

/*
 * The record as {"crash":{"f":1,"boot":12,"v":18219008,"why":4,"lost":0,"r":[pc,lr,sp,psr,cfsr,far,f0,f1,f2,f3]}},
 * for the shadow: its format, the boot that crashed, the version as one number (major << 24 | minor << 16
 * | revision << 8 | build), the reason's number, how many later crashes were not recorded ("lost", 0 too:
 * AWS IoT merges an update into the shadow key by key, so a key left out keeps the record before's), and
 * the ten words from pc on, in decimal, a frame that was not found as 0. Numbers keep
 * it short in flash and on the wire; the cloud turns them back into words and hex. Returns its length,
 * or -1 if it does not fit.
 */
int crash_record_json(const struct crash_record *record, char *buf, size_t len);

#endif /* CRASH_RECORD_H_ */
