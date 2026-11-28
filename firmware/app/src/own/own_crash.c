/*
 * Our own record of a crash (crash_record.h), filled by Zephyr's fatal error hook: see own.h.
 *
 * Zephyr calls k_sys_fatal_error_handler() for every fatal error, a CPU fault, a k_panic() or k_oops(), a
 * failed __ASSERT() or a stack that ran into its limit, still in the exception and on its stack, after it
 * has logged the registers. This one replaces the weak default, which halts: it fills the record from
 * what the exception stacked and restarts the board, as the SDK did in images with Memfault. Nothing else
 * may define it (CONFIG_RESET_ON_FATAL_ERROR is off, and the Memfault SDK, which wraps the whole fatal
 * error path, is not in this build).
 */

#include "own.h"

#include <app_version.h>
#include <cmsis_core.h>
#include <zephyr/devicetree.h>
#include <zephyr/fatal.h>
#include <zephyr/kernel.h>
#include <zephyr/linker/linker-defs.h>
#include <zephyr/linker/section_tags.h>
#include <zephyr/logging/log_ctrl.h>
#include <zephyr/sys/__assert.h>
#include <zephyr/sys/reboot.h>

#include "boot_diary.h"
#include "crash_record.h"

/* The registers that say where the stacked frame is. */
BUILD_ASSERT(IS_ENABLED(CONFIG_EXTRA_EXCEPTION_INFO), "the crash record needs EXC_RETURN and MSP");
BUILD_ASSERT(CRASH_ZEPHYR_STACK_CHK_FAIL == K_ERR_STACK_CHK_FAIL &&
		     CRASH_ZEPHYR_KERNEL_OOPS == K_ERR_KERNEL_OOPS &&
		     CRASH_ZEPHYR_KERNEL_PANIC == K_ERR_KERNEL_PANIC,
	     "crash_record.h's copy of Zephyr's reasons");

/*
 * The record of the last crash, in the RAM after the application's that nothing initialises:
 * CRASH_RECORD in the board's overlay, at the same address in every image from 1.22.0. The newest
 * crash takes its place.
 */
static struct crash_record crash Z_GENERIC_SECTION(CRASH_RECORD);
BUILD_ASSERT(sizeof(struct crash_record) == DT_REG_SIZE(DT_NODELABEL(sram0_ns_crash_record)),
	     "the crash record must fill its region, CRASH_RECORD");

/* The application's RAM, where the stack that faulted is. */
#define CRASH_RAM_START DT_REG_ADDR(DT_CHOSEN(zephyr_sram))
#define CRASH_RAM_END   (CRASH_RAM_START + DT_REG_SIZE(DT_CHOSEN(zephyr_sram)))

/* EXC_RETURN: the frame is on the process stack, and it is a standard one (no FP registers). */
#define EXC_RETURN_SPSEL BIT(2)
#define EXC_RETURN_FTYPE BIT(4)
/* xPSR bit 9: the exception added a word to align the stack. */
#define XPSR_ALIGNED BIT(9)
#define FRAME_WORDS      8
#define FRAME_FP_EXTRA   0x48u

/* A failed __ASSERT() goes through here into k_panic(): the record says assert, not panic. */
static bool asserted;

#if defined(CONFIG_ASSERT)
#if defined(CONFIG_ASSERT_NO_FILE_INFO)
void assert_post_action(void)
#else
void assert_post_action(const char *file, unsigned int line)
#endif
{
#if !defined(CONFIG_ASSERT_NO_FILE_INFO)
	ARG_UNUSED(file);
	ARG_UNUSED(line);
#endif
	asserted = true;
	k_panic();
}
#endif

static uint32_t code_before(uint32_t address)
{
	const uint16_t *code = (const uint16_t *)(uintptr_t)(address - 4);

	return code[0] | ((uint32_t)code[1] << 16);
}

/*
 * Where the frame of the exception is: on the process stack (a thread), or on the main stack (an
 * interrupt). Zephyr hands the hook a copy of it, so the frame is taken only where its pc and lr are
 * the copy's. 0 when it is not found.
 */
static uint32_t stacked_frame(const struct arch_esf *esf)
{
	uint32_t exc_return = esf->extra_info.exc_return;
	uint32_t at = (exc_return & EXC_RETURN_SPSEL) ? __get_PSP() : esf->extra_info.msp;
	const uint32_t *frame = (const uint32_t *)(uintptr_t)at;

	if (at < CRASH_RAM_START || at + FRAME_WORDS * 4 > CRASH_RAM_END || (at & 3u) != 0) {
		return 0;
	}
	/* r0, r1, r2, r3, r12, lr, pc, xpsr. */
	if (frame[5] != esf->basic.lr || frame[6] != esf->basic.pc) {
		return 0;
	}
	return at;
}

void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf)
{
	struct crash_input input = {
		.reason = crash_reason_of(reason, __get_IPSR() & IPSR_ISR_Msk, SCB->CFSR, asserted),
		.version = ((uint32_t)APP_VERSION_MAJOR << 24) | ((uint32_t)APP_VERSION_MINOR << 16) |
			   ((uint32_t)APP_PATCHLEVEL << 8) | (uint32_t)APP_TWEAK,
		.boot = boot_diary_boots(),
		.cfsr = SCB->CFSR,
		.mmfar = SCB->MMFAR,
		.bfar = SCB->BFAR,
		.code_start = (uint32_t)(uintptr_t)__text_region_start,
		.code_end = (uint32_t)(uintptr_t)__text_region_end,
		.code_before = code_before,
	};

	if (esf != NULL) {
		uint32_t frame = stacked_frame(esf);

		input.pc = esf->basic.pc;
		input.lr = esf->basic.lr;
		input.psr = esf->basic.xpsr;
		if (frame != 0) {
			/* The stack pointer before the exception, as the SDK worked it out. */
			uint32_t sp = frame + FRAME_WORDS * 4;

			if ((esf->extra_info.exc_return & EXC_RETURN_FTYPE) == 0) {
				sp += FRAME_FP_EXTRA;
			}
			if (((const uint32_t *)(uintptr_t)frame)[7] & XPSR_ALIGNED) {
				sp += 4;
			}
			input.sp = sp;
			/* At most CRASH_RECORD_SCAN_WORDS of it, from sp up. */
			if (sp < CRASH_RAM_END) {
				input.stack = (const uint32_t *)(uintptr_t)sp;
				input.stack_words = (CRASH_RAM_END - sp) / 4;
			}
		}
	}
	crash_record_fill(&crash, &input);

	LOG_PANIC();
	sys_reboot(SYS_REBOOT_COLD);
}

int own_crash_json(char *buf, size_t len)
{
	return crash_record_valid(&crash) ? crash_record_json(&crash, buf, len) : 0;
}
