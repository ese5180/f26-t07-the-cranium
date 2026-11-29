/*
 * Our own record of a crash (crash_record.h), filled by Zephyr's fatal error hook: see own.h.
 *
 * Zephyr calls k_sys_fatal_error_handler() for every fatal error, a CPU fault, a k_panic() or k_oops(), a
 * failed __ASSERT() or a stack that ran into its limit, still in the exception and on its stack, after it
 * has logged the registers. This one replaces the weak default, which halts: it fills the record from
 * what the exception stacked and restarts the board, as the SDK did in images with Memfault. Nothing else
 * may define it (CONFIG_RESET_ON_FATAL_ERROR is off, and the Memfault SDK, which wraps the whole fatal
 * error path, is not in this build).
 *
 * By then Zephyr's fault handlers have cleared CFSR's bits, MMARVALID and BFARVALID with them, so the
 * status registers are kept as the fault came in by __wrap_z_arm_fault() below, which runs first
 * (CMakeLists.txt links with --wrap=z_arm_fault, as the Memfault SDK's MEMFAULT_CACHE_FAULT_REGS does).
 * A bus fault, a SecureFault or the SPU's interrupt is TF-M's to take first: it passes it on through
 * NCS's tfm_ns_fault_handler_callback(), which never enters z_arm_fault(), and the registers come from
 * TF-M's copy instead (tfm_ns_fault_get_context()), as the non-secure reads of them are zero. The class
 * of the fault is Zephyr's reason on both paths (crash_reason_of()).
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

#if defined(CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING)
#include <tfm_ioctl_api.h>
#endif

#include "boot_diary.h"
#include "crash_record.h"

/* The registers that say where the stacked frame is. */
BUILD_ASSERT(IS_ENABLED(CONFIG_EXTRA_EXCEPTION_INFO), "the crash record needs EXC_RETURN and MSP");
BUILD_ASSERT(CRASH_ZEPHYR_STACK_CHK_FAIL == K_ERR_STACK_CHK_FAIL &&
		     CRASH_ZEPHYR_KERNEL_OOPS == K_ERR_KERNEL_OOPS &&
		     CRASH_ZEPHYR_KERNEL_PANIC == K_ERR_KERNEL_PANIC &&
		     CRASH_ZEPHYR_ARM_MEM == K_ERR_ARM_MEM_GENERIC &&
		     CRASH_ZEPHYR_ARM_BUS == K_ERR_ARM_BUS_GENERIC &&
		     CRASH_ZEPHYR_ARM_USAGE == K_ERR_ARM_USAGE_GENERIC &&
		     CRASH_ZEPHYR_ARM_USAGE_STACKOVF == K_ERR_ARM_USAGE_STACK_OVERFLOW &&
		     CRASH_ZEPHYR_ARM_SECURE == K_ERR_ARM_SECURE_GENERIC &&
		     CRASH_ZEPHYR_ARM_END == K_ERR_ARM_SECURE_LAZY_STATE_ERROR + 1,
	     "crash_record.h's copy of Zephyr's reasons");
/* The class of a fault is Zephyr's reason: it must not fold them all into K_ERR_CPU_EXCEPTION. */
BUILD_ASSERT(!IS_ENABLED(CONFIG_SIMPLIFIED_EXCEPTION_CODES), "the crash record needs Zephyr's fault classes");

#if defined(CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING)
/* NCS's (nrf/modules/trusted-firmware-m/tfm_ns_fault.h, not on the application's include path). */
struct tfm_ns_fault_service_handler_context *tfm_ns_fault_get_context(void);
#endif

/*
 * The board's memory at a 32-bit address. The host tests (tests/host/test_own_crash.c) map the addresses
 * the hook reads onto memory of their own, so that the code below runs there as it is.
 */
#ifndef CRASH_MEMORY
#define CRASH_MEMORY(address) ((const void *)(uintptr_t)(address))
#endif

/*
 * The record of the last crash, in the RAM after the application's that nothing initialises:
 * CRASH_RECORD in the board's overlay, at the same address in every image from 1.22.0. Each boot's
 * first crash takes its place once AWS IoT has acknowledged the one before (boot_diary.c, own_crash_sent());
 * until then a crash only counts itself in it as lost, so a crash loop before the board reaches the cloud
 * sends its first crash and how many came after. A fault while one is handled does neither.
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

/* The status registers as the last fault came in (__wrap_z_arm_fault()), before Zephyr cleared them. */
static struct {
	uint32_t cfsr;
	uint32_t mmfar;
	uint32_t bfar;
} fault;

void __real_z_arm_fault(uint32_t msp, uint32_t psp, uint32_t exc_return, _callee_saved_t *callee_regs);

/* Zephyr's fault entry (fault_s.S) calls this in place of z_arm_fault(): see the top of the file. */
void __wrap_z_arm_fault(uint32_t msp, uint32_t psp, uint32_t exc_return, _callee_saved_t *callee_regs)
{
	if (!handling) {
		/* The addresses first: CFSR's VALID bits say whether the ones read are the fault's. */
		fault.mmfar = SCB->MMFAR;
		fault.bfar = SCB->BFAR;
		fault.cfsr = SCB->CFSR;
	}
	__real_z_arm_fault(msp, psp, exc_return, callee_regs);
	/* Back: a fault that Zephyr recovered from. None of it belongs to a later fatal error. */
	if (!handling) {
		fault.cfsr = 0;
		fault.mmfar = 0;
		fault.bfar = 0;
	}
}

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
	const uint16_t *code = CRASH_MEMORY(address - 4);

	return code[0] | ((uint32_t)code[1] << 16);
}

static void record(unsigned int reason, const struct arch_esf *esf)
{
	uint32_t vector = __get_IPSR() & CRASH_IPSR_VECTOR;
	struct crash_input input = {
		.version = ((uint32_t)APP_VERSION_MAJOR << 24) | ((uint32_t)APP_VERSION_MINOR << 16) |
			   ((uint32_t)APP_PATCHLEVEL << 8) | (uint32_t)APP_TWEAK,
		/* 0 before main() began the diary: the next boot's diary gives it its number. */
		.boot = boot_diary_boots(),
		.assert_site = assert_site,
		.cfsr = fault.cfsr,
		.mmfar = fault.mmfar,
		.bfar = fault.bfar,
		.code_start = (uint32_t)(uintptr_t)__text_region_start,
		.code_end = (uint32_t)(uintptr_t)__text_region_end,
		.code_before = code_before,
	};
#if defined(CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING)
	/* NULL unless TF-M took this fault and passed it on. */
	const struct tfm_ns_fault_service_handler_context *tfm = tfm_ns_fault_get_context();

	if (tfm != NULL) {
		crash_input_tfm(&input, &vector, tfm->status.vectactive, tfm->status.cfsr,
				tfm->status.sfsr, tfm->status.mmfar, tfm->status.bfar, tfm->status.sfar);
	}
#endif
	input.reason = crash_reason_of(reason, vector, input.cfsr, asserted);

	if (esf != NULL) {
		const struct crash_esf regs = {
			.pc = esf->basic.pc,
			.lr = esf->basic.lr,
			.xpsr = esf->basic.xpsr,
			.exc_return = esf->extra_info.exc_return,
		};
		/*
		 * A thread's frame is on the process stack, which the handler leaves as it was. A k_panic() or a
		 * failed __ASSERT() in an interrupt finds none: z_do_kernel_oops() hands no MSP (only z_arm_fault()
		 * does), so its record has pc and lr, and no sp or frames.
		 */
		uint32_t at = crash_frame_at(regs.exc_return, __get_PSP(), esf->extra_info.msp,
					     CRASH_RAM_START, CRASH_RAM_END);

		crash_input_frame(&input, &regs, at, at == 0 ? NULL : CRASH_MEMORY(at), CRASH_RAM_END);
	}
	(void)crash_record_take(&crash, &input);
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

bool own_crash_unsent(void)
{
	return crash_record_valid(&crash) && !crash.sent;
}

void own_crash_sent(void)
{
	(void)crash_record_sent(&crash);
}
