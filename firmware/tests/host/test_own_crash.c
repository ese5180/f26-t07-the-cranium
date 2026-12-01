/*
 * Host-side tests of src/own/own_crash.c, from 1.22.4: Zephyr's fatal error hook that fills our own crash
 * record, and the wrapper of z_arm_fault() that keeps the status registers before Zephyr clears them.
 * That each boot keeps its first crash, a fault while it is handled (the log's flush, the restart) going
 * straight to the restart; that a record AWS IoT has not acknowledged is kept, a later crash only counted
 * as lost; that a failed __ASSERT() is recorded where it failed, not at the svc every assert shares; the
 * reason from Zephyr's class, IPSR and CFSR, the version and the boot; TF-M's copy of the registers for a
 * fault it took first; and the diary's number for a crash before main(). The real file is included, with
 * crash_record.c; what it takes from Zephyr and the CPU is faked here (tests/host/stubs/own_crash/ has
 * empty headers in its place). The board's memory at the 32-bit addresses the hook reads (the top of the
 * application's RAM, past its end, the code) is mapped onto this file's own arrays (CRASH_MEMORY), so
 * the frame lookup, the stack scan and the code reads run as they are.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---- fakes of Zephyr and the CPU ------------------------------------------------------------ */

#define CONFIG_ASSERT                              1
#define CONFIG_EXTRA_EXCEPTION_INFO                1
#define CONFIG_APP_OWN_CRASH_RECORD                1
#define CONFIG_SIMPLIFIED_EXCEPTION_CODES          0
#define CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING 1

#define BUILD_ASSERT(condition, message) _Static_assert(condition, message)
#define IS_ENABLED(option)               (option)
#define ARG_UNUSED(x)                    (void)(x)
#define Z_GENERIC_SECTION(name)

/* <zephyr/fatal_types.h> and <zephyr/arch/arm/arch.h>. */
#define K_ERR_CPU_EXCEPTION                   0
#define K_ERR_STACK_CHK_FAIL                  2
#define K_ERR_KERNEL_OOPS                     3
#define K_ERR_KERNEL_PANIC                    4
#define K_ERR_ARM_MEM_GENERIC                 16
#define K_ERR_ARM_MEM_DATA_ACCESS             19
#define K_ERR_ARM_BUS_GENERIC                 22
#define K_ERR_ARM_BUS_PRECISE_DATA_BUS        25
#define K_ERR_ARM_USAGE_GENERIC               29
#define K_ERR_ARM_USAGE_STACK_OVERFLOW        32
#define K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION 36
#define K_ERR_ARM_SECURE_GENERIC              37
#define K_ERR_ARM_SECURE_ATTRIBUTION_UNIT     41
#define K_ERR_ARM_SECURE_LAZY_STATE_ERROR     44

#define APP_VERSION_MAJOR 1
#define APP_VERSION_MINOR 22
#define APP_PATCHLEVEL    4
#define APP_TWEAK         0

/* The overlay's record region and the application's RAM. */
#define DT_NODELABEL(label)                  NODE_##label
#define DT_CHOSEN(chosen)                    NODE_##chosen
#define DT_REG_ADDR(node)                    DT_REG_ADDR_(node)
#define DT_REG_ADDR_(node)                   node##_ADDR
#define DT_REG_SIZE(node)                    DT_REG_SIZE_(node)
#define DT_REG_SIZE_(node)                   node##_SIZE
#define NODE_sram0_ns_crash_record_SIZE      60
#define NODE_zephyr_sram_ADDR                0x2000c000u
#define NODE_zephyr_sram_SIZE                0x63f7cu

#define RAM_START NODE_zephyr_sram_ADDR
#define RAM_END   (NODE_zephyr_sram_ADDR + NODE_zephyr_sram_SIZE)

/* The image's code, as the linker names its bounds. */
#define CODE_START          0x10000u
#define CODE_END            0x11000u
#define __text_region_start ((char *)(uintptr_t)CODE_START)
#define __text_region_end   ((char *)(uintptr_t)CODE_END)

/*
 * The board's memory: the top RAM_WINDOW bytes of the application's RAM, the PAST_END bytes after it
 * (the crash record's region, then MCUboot's heap marker), which the hook must never take for a stack,
 * and the code. Any other address the hook reads is counted in stray_reads.
 */
#define RAM_WINDOW 0x1000u
#define PAST_END   0x100u
static uint32_t ram[(RAM_WINDOW + PAST_END) / 4];
static uint16_t code[(CODE_END - CODE_START) / 2];
static int stray_reads;

static const void *board_memory(uint32_t address)
{
	static const uint32_t nothing[64];

	if (address >= RAM_END - RAM_WINDOW && address < RAM_END + PAST_END) {
		return (const uint8_t *)ram + (address - (RAM_END - RAM_WINDOW));
	}
	if (address >= CODE_START && address < CODE_END) {
		return (const uint8_t *)code + (address - CODE_START);
	}
	stray_reads++;
	return nothing;
}
#define CRASH_MEMORY(address) board_memory((uint32_t)(address))

/* A word of the board's RAM. */
static void ram_word(uint32_t address, uint32_t value)
{
	ram[(address - (RAM_END - RAM_WINDOW)) / 4] = value;
}

struct arch_esf {
	struct {
		uint32_t r0, r1, r2, r3, r12, lr, pc, xpsr;
	} basic;
	struct {
		void *callee;
		uint32_t msp;
		uint32_t exc_return;
	} extra_info;
};

typedef struct _callee_saved _callee_saved_t;

static struct {
	uint32_t CFSR;
	uint32_t MMFAR;
	uint32_t BFAR;
} scb;
#define SCB (&scb)

static uint32_t ipsr;
static uint32_t psp;

static uint32_t __get_IPSR(void)
{
	return ipsr;
}

static uint32_t __get_PSP(void)
{
	return psp;
}

static int log_panics;
#define LOG_PANIC() (log_panics++)

#define SYS_REBOOT_COLD 1
static int reboots;

/* The real one never returns; this one counts, so that the test sees what the hook does next. */
void sys_reboot(int type)
{
	(void)type;
	reboots++;
}

static uint32_t boots = 12;

uint32_t boot_diary_boots(void)
{
	return boots;
}

/* k_panic() is the svc that brings Zephyr's fatal error path into the hook, with IPSR 11. */
static struct arch_esf panic_esf;
void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf);

static void fake_panic(void)
{
	ipsr = 11;
	k_sys_fatal_error_handler(K_ERR_KERNEL_PANIC, &panic_esf);
}
#define k_panic() fake_panic()

/* NCS's copy of a fault TF-M took (<tfm_ioctl_api.h>): only the part the hook reads. */
struct tfm_ns_fault_service_handler_context {
	bool valid;
	struct {
		uint32_t msp, psp, exc_return, control, cfsr, hfsr, sfsr, bfar, mmfar, sfar, spu_events,
			vectactive;
	} status;
};
static struct tfm_ns_fault_service_handler_context tfm_context;

struct tfm_ns_fault_service_handler_context *tfm_ns_fault_get_context(void)
{
	return tfm_context.valid ? &tfm_context : NULL;
}

/*
 * Zephyr's z_arm_fault(), as far as the hook sees it: it works out the class of the fault from CFSR,
 * clears CFSR's bits (MMARVALID and BFARVALID with them), then, unless it recovers, goes into the hook
 * with that reason and its copy of the frame.
 */
static unsigned int zephyr_reason;
static struct arch_esf *zephyr_esf;
static bool zephyr_recovers;
static int real_faults;

void __real_z_arm_fault(uint32_t msp, uint32_t psp_at_fault, uint32_t exc_return, _callee_saved_t *callee)
{
	(void)msp;
	(void)psp_at_fault;
	(void)exc_return;
	(void)callee;
	real_faults++;
	scb.CFSR = 0;
	if (!zephyr_recovers) {
		k_sys_fatal_error_handler(zephyr_reason, zephyr_esf);
	}
}

#include "own_crash.c"
#include "crash_record.c"

/* ---- the checks ----------------------------------------------------------------------------- */

static int failures;
static int checks;

#define CHECK(condition)                                                                     \
	do {                                                                                 \
		checks++;                                                                    \
		if (!(condition)) {                                                          \
			failures++;                                                          \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);         \
		}                                                                            \
	} while (0)

/* A restart: RAM that nothing initialises keeps the record; the rest starts again. */
static void restart(void)
{
	handling = false;
	asserted = false;
	assert_site = 0;
	log_panics = 0;
	reboots = 0;
	ipsr = 0;
	psp = 0;
	memset(&fault, 0, sizeof(fault));
	memset(&scb, 0, sizeof(scb));
	memset(&tfm_context, 0, sizeof(tfm_context));
	zephyr_recovers = false;
	real_faults = 0;
}

/* A power-on: no record either. */
static void power_on(void)
{
	restart();
	memset(&crash, 0, sizeof(crash));
	memset(ram, 0, sizeof(ram));
	memset(code, 0, sizeof(code));
	stray_reads = 0;
}

/* A fault as the CPU raises it: into Zephyr's entry, which calls the wrapper first. */
static void fault_in(unsigned int reason, struct arch_esf *esf)
{
	zephyr_reason = reason;
	zephyr_esf = esf;
	__wrap_z_arm_fault(esf == NULL ? 0 : esf->extra_info.msp, psp,
			   esf == NULL ? 0 : esf->extra_info.exc_return, NULL);
}

static struct arch_esf a_usage_fault(void)
{
	struct arch_esf esf = { 0 };

	esf.basic.pc = 0x1a2b4u;
	esf.basic.lr = 0x1a2a1u;
	esf.basic.xpsr = 0x61000000u;
	esf.extra_info.exc_return = 0xffffffbcu;
	return esf;
}

static void test_a_fault_is_recorded_and_the_board_restarts(void)
{
	struct arch_esf esf = a_usage_fault();
	char json[CRASH_RECORD_JSON_MAX];

	power_on();
	memset(&crash, 0xa5, sizeof(crash));
	ipsr = 6;
	/* An undefined instruction (UDF, __builtin_trap()): Zephyr clears CFSR before the hook. */
	scb.CFSR = 0x10000u;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(real_faults == 1);
	CHECK(scb.CFSR == 0);
	CHECK(crash_record_valid(&crash));
	CHECK(crash.reason == CRASH_USAGEFAULT);
	CHECK(crash.version == 0x01160400u);
	CHECK(crash.boot == 12);
	CHECK(crash.pc == 0x1a2b4u);
	CHECK(crash.lr == 0x1a2a1u);
	/* psp 0 is in no RAM: Zephyr's copy of the xPSR, and no stack. */
	CHECK(crash.psr == 0x61000000u);
	CHECK(crash.sp == 0);
	/* As the fault came in, not as Zephyr left it. */
	CHECK(crash.cfsr == 0x10000u);
	CHECK(crash.far == 0);
	CHECK(crash.sent == 0);
	CHECK(log_panics == 1);
	CHECK(reboots == 1);
	CHECK(own_crash_json(json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"boot\":12,\"v\":18220032,\"why\":4,\"lost\":0,\"r\":[") != NULL);
	CHECK(!own_crash_unnumbered());
	CHECK(own_crash_unsent());
	CHECK(stray_reads == 0);
}

static void test_the_registers_as_the_fault_came_in(void)
{
	struct arch_esf esf = a_usage_fault();

	/* A data access the MPU forbids, with its address (MMARVALID): both, though Zephyr cleared CFSR. */
	power_on();
	ipsr = 4;
	scb.CFSR = 0x82u;
	scb.MMFAR = 0x20080000u;
	scb.BFAR = 0x1234u;
	fault_in(K_ERR_ARM_MEM_DATA_ACCESS, &esf);
	CHECK(crash.reason == CRASH_MEMMANAGE);
	CHECK(crash.cfsr == 0x82u);
	CHECK(crash.far == 0x20080000u);

	/* A precise bus fault that escalated to a hard fault: Zephyr's class, not IPSR's 3. */
	own_crash_sent();
	restart();
	ipsr = 3;
	scb.CFSR = 0x8200u;
	scb.BFAR = 0x50000000u;
	fault_in(K_ERR_ARM_BUS_PRECISE_DATA_BUS, &esf);
	CHECK(crash.reason == CRASH_BUSFAULT);
	CHECK(crash.cfsr == 0x8200u);
	CHECK(crash.far == 0x50000000u);

	/* A fault Zephyr recovered from leaves nothing for a later k_panic(). */
	own_crash_sent();
	restart();
	scb.CFSR = 0x82u;
	scb.MMFAR = 0x20080000u;
	zephyr_recovers = true;
	fault_in(K_ERR_ARM_MEM_DATA_ACCESS, &esf);
	CHECK(reboots == 0);
	CHECK(crash.reason == CRASH_BUSFAULT);
	panic_esf = a_usage_fault();
	fake_panic();
	CHECK(crash.reason == CRASH_PANIC);
	CHECK(crash.cfsr == 0);
	CHECK(crash.far == 0);

	/* A k_panic() never goes through z_arm_fault(): no status registers, whatever CFSR holds. */
	own_crash_sent();
	restart();
	scb.CFSR = 0x10000u;
	fake_panic();
	CHECK(crash.reason == CRASH_PANIC);
	CHECK(crash.cfsr == 0);
}

static void test_a_fault_tfm_took_first(void)
{
	struct arch_esf esf = a_usage_fault();

	/*
	 * A NULL read, which TF-M takes as a SecureFault and passes on: its SFSR (AUVIOL, SFARVALID) and
	 * SFAR from TF-M's copy, as the non-secure reads are zero; IPSR is TF-M's vector, 7.
	 */
	power_on();
	ipsr = 7;
	tfm_context.valid = true;
	tfm_context.status.vectactive = 7;
	tfm_context.status.sfsr = 0x48u;
	tfm_context.status.sfar = 0x00000004u;
	tfm_context.status.cfsr = 0;
	k_sys_fatal_error_handler(K_ERR_ARM_SECURE_ATTRIBUTION_UNIT, &esf);
	CHECK(crash.reason == CRASH_SECUREFAULT);
	CHECK(crash.cfsr == 0x48u);
	CHECK(crash.far == 0x00000004u);

	/* A bus fault TF-M took: its CFSR and BFAR. */
	own_crash_sent();
	restart();
	ipsr = 5;
	tfm_context.valid = true;
	tfm_context.status.vectactive = 5;
	tfm_context.status.cfsr = 0x8200u;
	tfm_context.status.bfar = 0x40001000u;
	tfm_context.status.sfsr = 0x48u;
	k_sys_fatal_error_handler(K_ERR_ARM_BUS_PRECISE_DATA_BUS, &esf);
	CHECK(crash.reason == CRASH_BUSFAULT);
	CHECK(crash.cfsr == 0x8200u);
	CHECK(crash.far == 0x40001000u);

	/* The SPU's interrupt (IPSR 19): a memory protection fault, as NCS's callback says it. */
	own_crash_sent();
	restart();
	ipsr = 19;
	tfm_context.valid = true;
	tfm_context.status.vectactive = 19;
	k_sys_fatal_error_handler(K_ERR_ARM_MEM_DATA_ACCESS, &esf);
	CHECK(crash.reason == CRASH_MEMMANAGE);
	CHECK(crash.cfsr == 0);

	/* With no class at all, TF-M's vector says it: 7 is a SecureFault, not IPSR's. */
	own_crash_sent();
	restart();
	ipsr = 3;
	tfm_context.valid = true;
	tfm_context.status.vectactive = 7;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &esf);
	CHECK(crash.reason == CRASH_SECUREFAULT);
}

static void test_a_fault_while_one_is_handled_keeps_the_first(void)
{
	struct arch_esf esf = a_usage_fault();
	struct arch_esf in_the_log = { 0 };
	struct crash_record first;

	power_on();
	ipsr = 6;
	scb.CFSR = 0x10000u;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	memcpy(&first, &crash, sizeof(first));

	/* The log's flush faults: a hard fault at a pc in the logging code comes back into the hook. */
	in_the_log.basic.pc = 0x5a000u;
	in_the_log.basic.lr = 0x5a101u;
	ipsr = 3;
	scb.CFSR = 0x8200u;
	scb.BFAR = 0x40000000u;
	fault_in(K_ERR_ARM_BUS_PRECISE_DATA_BUS, &in_the_log);
	CHECK(memcmp(&first, &crash, sizeof(first)) == 0);
	CHECK(crash.reason == CRASH_USAGEFAULT);
	CHECK(crash.pc == 0x1a2b4u);
	/* And the wrapper kept the first fault's registers, not the second's. */
	CHECK(fault.cfsr == 0x10000u);
	/* Straight to the restart: no second flush of the log. */
	CHECK(log_panics == 1);
	CHECK(reboots == 2);

	/* And so does a fault in the restart itself, as often as it comes. */
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, NULL);
	CHECK(memcmp(&first, &crash, sizeof(first)) == 0);
	CHECK(reboots == 3);

	/* Once AWS IoT has it, the next boot's first crash takes its place. */
	own_crash_sent();
	CHECK(!own_crash_unsent());
	restart();
	ipsr = 3;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &in_the_log);
	CHECK(crash.reason == CRASH_HARDFAULT);
	CHECK(crash.pc == 0x5a000u);
	CHECK(own_crash_unsent());
}

static void test_an_unsent_crash_is_kept_and_the_next_ones_counted(void)
{
	struct arch_esf esf = a_usage_fault();
	struct arch_esf next = a_usage_fault();
	char json[CRASH_RECORD_JSON_MAX];

	/* A crash loop before Wi-Fi is up: the first crash stays, the others are counted. */
	power_on();
	ipsr = 6;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	next.basic.pc = 0x2c000u;
	for (int boot = 13; boot < 16; boot++) {
		restart();
		boots = (uint32_t)boot;
		ipsr = 3;
		fault_in(K_ERR_ARM_BUS_GENERIC, &next);
		/* Each still restarts the board. */
		CHECK(reboots == 1);
	}
	boots = 12;
	CHECK(crash.pc == 0x1a2b4u);
	CHECK(crash.boot == 12);
	CHECK(crash.reason == CRASH_USAGEFAULT);
	CHECK(crash.lost == 3);
	CHECK(own_crash_json(json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"boot\":12,\"v\":18220032,\"why\":4,\"lost\":3,\"r\":[107188,") != NULL);

	/* Sent at last: the next crash is recorded, and nothing lost. */
	own_crash_sent();
	restart();
	fault_in(K_ERR_ARM_BUS_GENERIC, &next);
	CHECK(crash.pc == 0x2c000u);
	CHECK(crash.reason == CRASH_BUSFAULT);
	CHECK(crash.lost == 0);
}

/* A BL before each of these return addresses, in the board's code. */
static void a_call_before(uint32_t return_address)
{
	uint32_t at = (return_address & ~1u) - 4;

	code[(at - CODE_START) / 2] = 0xf7ffu;
	code[(at - CODE_START) / 2 + 1] = 0xfe9bu;
}

/* The frame an exception stacks at `at`: r0 to r3, r12, lr, pc, xPSR. */
static void a_frame(uint32_t at, const struct arch_esf *esf, uint32_t stacked_xpsr)
{
	for (uint32_t i = 0; i < 5; i++) {
		ram_word(at + 4 * i, 0xa0a0a000u + i);
	}
	ram_word(at + 20, esf->basic.lr);
	ram_word(at + 24, esf->basic.pc);
	ram_word(at + 28, stacked_xpsr);
}

static void test_a_thread_three_calls_deep(void)
{
	/* main() -> a() -> b() -> c(), which faults; lr is c()'s return into b(). */
	const uint32_t into_b = 0x10101u;
	const uint32_t into_a = 0x10201u;
	const uint32_t into_main = 0x10301u;
	struct arch_esf esf = a_usage_fault();
	uint32_t thread_frame = RAM_END - 0x400u;
	uint32_t isr_frame = RAM_END - 0x800u;

	power_on();
	esf.basic.pc = 0x10080u;
	esf.basic.lr = into_b;
	esf.extra_info.exc_return = 0xffffffbcu; /* thread, process stack, standard frame */
	esf.extra_info.msp = isr_frame;
	psp = thread_frame;
	a_call_before(into_b);
	a_call_before(into_a);
	a_call_before(into_main);
	a_frame(thread_frame, &esf, 0x21000000u);
	/* Above the frame: saved registers, then the two callers' return addresses, a word of data that
	 * points into the code without a call before it, and the outer one. */
	ram_word(thread_frame + 0x20, 0x20001234u);
	ram_word(thread_frame + 0x24, into_b);
	ram_word(thread_frame + 0x28, into_a);
	ram_word(thread_frame + 0x2c, 0x10401u);
	ram_word(thread_frame + 0x30, into_main);
	/* The main stack holds another frame that is not this one. */
	ram_word(isr_frame + 20, 0x10501u);
	ram_word(isr_frame + 24, 0x10600u);
	ipsr = 6;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	/* The stack pointer the thread had, its xPSR as stacked, and the two callers above lr. */
	CHECK(crash.sp == thread_frame + 0x20);
	CHECK(crash.psr == 0x21000000u);
	CHECK(crash.lr == into_b);
	CHECK(crash.frames[0] == into_a);
	CHECK(crash.frames[1] == into_main);
	CHECK(crash.frames[2] == 0);
	CHECK(stray_reads == 0);
}

static void test_a_crash_in_an_interrupt(void)
{
	struct arch_esf esf = a_usage_fault();
	uint32_t isr_frame = RAM_END - 0x800u;
	uint32_t thread_frame = RAM_END - 0x400u;

	/* A k_timer callback faults: the frame is on the main stack (EXC_RETURN SPSEL 0). */
	power_on();
	esf.basic.pc = 0x10080u;
	esf.basic.lr = 0x10101u;
	esf.extra_info.exc_return = 0xfffffff1u; /* handler, main stack, standard frame */
	esf.extra_info.msp = isr_frame;
	psp = thread_frame;
	a_frame(isr_frame, &esf, 0x2100002au);
	ram_word(thread_frame + 20, 0x10501u);
	ram_word(thread_frame + 24, 0x10600u);
	ipsr = 6;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(crash.sp == isr_frame + 0x20);
	CHECK(crash.psr == 0x2100002au);
	CHECK(stray_reads == 0);
}

static void test_nothing_past_the_end_of_ram(void)
{
	struct arch_esf esf = a_usage_fault();
	const uint32_t into_b = 0x10101u;

	/* The last frame that fits: its stack pointer is the end of RAM, so no stack is looked at. */
	power_on();
	esf.basic.lr = 0x10081u;
	a_call_before(into_b);
	psp = RAM_END - 0x20u;
	a_frame(psp, &esf, 0x21000000u);
	/* Past the end, a word that would pass for a return address. */
	ram_word(RAM_END, into_b);
	ram_word(RAM_END + 0x40u, into_b);
	ipsr = 6;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(crash.sp == RAM_END);
	CHECK(crash.psr == 0x21000000u);
	CHECK(crash.frames[0] == 0);

	/* A frame that would run past the end is no frame at all. */
	own_crash_sent();
	restart();
	psp = RAM_END - 0x1cu;
	a_frame(psp, &esf, 0x21000000u);
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(crash.sp == 0);
	CHECK(crash.psr == 0x61000000u);
	CHECK(crash.frames[0] == 0);

	/* Two words of stack before the end: only those are scanned. */
	own_crash_sent();
	restart();
	psp = RAM_END - 0x28u;
	a_frame(psp, &esf, 0x21000000u);
	ram_word(RAM_END - 8u, 0x20001234u);
	ram_word(RAM_END - 4u, 0x20005678u);
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(crash.sp == RAM_END - 8u);
	CHECK(crash.frames[0] == 0);
	CHECK(stray_reads == 0);
}

/*
 * Two places that assert, called so that nothing can inline assert_post_action() into them, and with
 * something after each call, so that none is a tail call: its return address is in the function.
 */
static void (*volatile post_action)(const char *file, unsigned int line) = assert_post_action;
static volatile int returned;

__attribute__((noinline)) static void assert_here(void)
{
	post_action(__FILE__, __LINE__);
	returned++;
}

__attribute__((noinline)) static void assert_there(void)
{
	post_action(__FILE__, __LINE__);
	returned++;
	post_action(__FILE__, __LINE__);
	returned++;
}

static void test_an_assert_is_recorded_where_it_failed(void)
{
	uint32_t here;
	uint32_t there;

	/* The exception's pc is always the svc in assert_post_action(). */
	panic_esf = a_usage_fault();
	panic_esf.basic.pc = 0x3bb42u;
	panic_esf.basic.lr = 0x2c4f7u;

	power_on();
	assert_here();
	CHECK(crash_record_valid(&crash));
	CHECK(crash.reason == CRASH_ASSERT);
	here = crash.pc;
	CHECK(here != 0x3bb42u);
	CHECK((here & 1u) == 0);
	/* In the function that asserted. */
	CHECK(here - (uint32_t)(uintptr_t)assert_here < 0x400u);
	CHECK(crash.lr == 0x2c4f7u);
	CHECK(log_panics == 1);
	CHECK(reboots == 1);

	own_crash_sent();
	restart();
	assert_there();
	there = crash.pc;
	CHECK(crash.reason == CRASH_ASSERT);
	CHECK(there - (uint32_t)(uintptr_t)assert_there < 0x400u);
	/* Two asserts, two pcs: the cloud makes two issues of them. */
	CHECK(here != there);
	/* The second assert_post_action() came while the first was handled: the first is kept. */
	CHECK(reboots == 2);

	/* A k_panic() of its own after a restart is a panic, at its own pc. */
	own_crash_sent();
	restart();
	fake_panic();
	CHECK(crash.reason == CRASH_PANIC);
	CHECK(crash.pc == 0x3bb42u);
}

static void test_a_crash_before_main_gets_its_boot_from_the_next(void)
{
	struct arch_esf esf = a_usage_fault();
	char json[CRASH_RECORD_JSON_MAX];

	/* A driver's start faults: the diary has not begun. */
	power_on();
	boots = 0;
	ipsr = 6;
	fault_in(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, &esf);
	CHECK(crash.boot == 0);
	CHECK(own_crash_unnumbered());
	/* The next boot's diary counts the boot that crashed (boot_diary_begin()). */
	CHECK(own_crash_number(13));
	CHECK(!own_crash_unnumbered());
	CHECK(!own_crash_number(14));
	CHECK(own_crash_json(json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"boot\":13,") != NULL);
	CHECK(own_crash_unsent());
	boots = 12;

	/* No record at all: nothing to number, nothing to send, nothing unsent. */
	memset(&crash, 0, sizeof(crash));
	CHECK(!own_crash_unnumbered());
	CHECK(!own_crash_number(13));
	CHECK(own_crash_json(json, sizeof(json)) == 0);
	CHECK(!own_crash_unsent());
	own_crash_sent();
	CHECK(!crash_record_valid(&crash));
}

static void test_the_reason_from_the_exception_and_zephyr(void)
{
	struct arch_esf esf = a_usage_fault();

	/* A stack that ran into its limit. */
	power_on();
	ipsr = 6;
	scb.CFSR = CRASH_CFSR_STKOF;
	fault_in(K_ERR_STACK_CHK_FAIL, &esf);
	CHECK(crash.reason == CRASH_STACK_OVERFLOW);
	CHECK(crash.cfsr == CRASH_CFSR_STKOF);

	/* With no class, only IPSR's exception number (its low 9 bits) counts. */
	own_crash_sent();
	restart();
	ipsr = 0x0b000004u;
	scb.CFSR = 0x82u;
	scb.MMFAR = 0x20080000u;
	fault_in(K_ERR_CPU_EXCEPTION, &esf);
	CHECK(crash.reason == CRASH_MEMMANAGE);
	CHECK(crash.far == 0x20080000u);

	/* No registers at all: a record still, with what the hook has. */
	own_crash_sent();
	restart();
	ipsr = 3;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, NULL);
	CHECK(crash_record_valid(&crash));
	CHECK(crash.reason == CRASH_HARDFAULT);
	CHECK(crash.pc == 0);
	CHECK(reboots == 1);
}

int main(void)
{
	test_a_fault_is_recorded_and_the_board_restarts();
	test_the_registers_as_the_fault_came_in();
	test_a_fault_tfm_took_first();
	test_a_fault_while_one_is_handled_keeps_the_first();
	test_an_unsent_crash_is_kept_and_the_next_ones_counted();
	test_a_thread_three_calls_deep();
	test_a_crash_in_an_interrupt();
	test_nothing_past_the_end_of_ram();
	test_an_assert_is_recorded_where_it_failed();
	test_a_crash_before_main_gets_its_boot_from_the_next();
	test_the_reason_from_the_exception_and_zephyr();

	printf("own_crash_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
