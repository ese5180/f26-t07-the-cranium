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
 * CRASH_RECORD in the board's overlay, at the same address in every image from 1.22.0. Each boot's
 * first crash takes its place; a fault while that one is handled does not.
 */
static struct crash_record crash Z_GENERIC_SECTION(CRASH_RECORD);
BUILD_ASSERT(sizeof(struct crash_record) == DT_REG_SIZE(DT_NODELABEL(sram0_ns_crash_record)),
	     "the crash record must fill its region, CRASH_RECORD");

/* The application's RAM, where the stack that faulted is. */
#define CRASH_RAM_START DT_REG_ADDR(DT_CHOSEN(zephyr_sram))
#define CRASH_RAM_END   (CRASH_RAM_START + DT_REG_SIZE(DT_CHOSEN(zephyr_sram)))

/* A failed __ASSERT() goes through here into k_panic(): the record says assert, at the assert. */
static bool asserted;
static uint32_t assert_site;

/*
 * Set by the first fatal error of this boot. A fault in what comes after the record (the log's flush,
 * the restart through TF-M) comes back into the hook as a hard fault: it keeps the first record and
 * goes straight to the restart.
 */
static bool handling;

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
	/* The exception's pc is the svc of k_panic() in here, the same for every assert. */
	assert_site = (uint32_t)(uintptr_t)__builtin_return_address(0);
	k_panic();
}
#endif

static uint32_t code_before(uint32_t address)
{
	const uint16_t *code = (const uint16_t *)(uintptr_t)(address - 4);

	return code[0] | ((uint32_t)code[1] << 16);
}

static void record(unsigned int reason, const struct arch_esf *esf)
{
	struct crash_input input = {
		.reason = crash_reason_of(reason, __get_IPSR() & CRASH_IPSR_VECTOR, SCB->CFSR, asserted),
		.version = ((uint32_t)APP_VERSION_MAJOR << 24) | ((uint32_t)APP_VERSION_MINOR << 16) |
			   ((uint32_t)APP_PATCHLEVEL << 8) | (uint32_t)APP_TWEAK,
		/* 0 before main() began the diary: the next boot's diary gives it its number. */
		.boot = boot_diary_boots(),
		.assert_site = assert_site,
		.cfsr = SCB->CFSR,
		.mmfar = SCB->MMFAR,
		.bfar = SCB->BFAR,
		.code_start = (uint32_t)(uintptr_t)__text_region_start,
		.code_end = (uint32_t)(uintptr_t)__text_region_end,
		.code_before = code_before,
	};

	if (esf != NULL) {
		const struct crash_esf regs = {
			.pc = esf->basic.pc,
			.lr = esf->basic.lr,
			.xpsr = esf->basic.xpsr,
			.exc_return = esf->extra_info.exc_return,
		};
		/* A thread's frame is on the process stack, which the handler leaves as it was. */
		uint32_t at = crash_frame_at(regs.exc_return, __get_PSP(), esf->extra_info.msp,
					     CRASH_RAM_START, CRASH_RAM_END);

		crash_input_frame(&input, &regs, at, at == 0 ? NULL : (const uint32_t *)(uintptr_t)at,
				  CRASH_RAM_END);
	}
	crash_record_fill(&crash, &input);
}

void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf)
{
	if (!handling) {
		handling = true;
		record(reason, esf);
		LOG_PANIC();
	}
	sys_reboot(SYS_REBOOT_COLD);
}

int own_crash_json(char *buf, size_t len)
{
	return crash_record_valid(&crash) ? crash_record_json(&crash, buf, len) : 0;
}

bool own_crash_number(uint32_t boot)
{
	return crash_record_number(&crash, boot);
}

bool own_crash_unnumbered(void)
{
	return crash_record_valid(&crash) && crash.boot == 0;
}
