/*
 * Our own diagnostics (#365), on a firmware with src/own (the Makefile's SIM_OWN): its own fatal error hook,
 * src/own/own_crash.c, with crash_record.c, on the simulated board. The CPU's side is faked as
 * tests/host/test_own_crash.c fakes it (that branch's stubs/own_crash/ comes first on the include path):
 * a fault comes in through __wrap_z_arm_fault(), Zephyr's z_arm_fault() clears CFSR and calls the hook,
 * and the hook's sys_reboot() is the simulator's, which restarts the board. The record is in RAM that a
 * restart leaves (this file's static, which the simulator's clear_ram() does not touch); a power-off
 * loses it.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sim_own.h"

#define CONFIG_ASSERT                              1
#define CONFIG_EXTRA_EXCEPTION_INFO                1
#define CONFIG_APP_OWN_CRASH_RECORD                1
#define CONFIG_SIMPLIFIED_EXCEPTION_CODES          0
#define CONFIG_TFM_ALLOW_NON_SECURE_FAULT_HANDLING 1

#define BUILD_ASSERT(condition, message) _Static_assert(condition, message)
#define IS_ENABLED(option)               (option)
#define ARG_UNUSED(x)                    (void)(x)
#define Z_GENERIC_SECTION(name)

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

/* The version the image was built as: here, the one the simulated slot runs. */
static unsigned int version_part(int which);
#define APP_VERSION_MAJOR version_part(0)
#define APP_VERSION_MINOR version_part(1)
#define APP_PATCHLEVEL    version_part(2)
#define APP_TWEAK         version_part(3)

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
#define CODE_START          0x10000u
#define CODE_END            0x11000u
#define __text_region_start ((char *)(uintptr_t)CODE_START)
#define __text_region_end   ((char *)(uintptr_t)CODE_END)

/* The top of the application's RAM and the code, as test_own_crash.c maps them. */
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

#define LOG_PANIC() ((void)0)
#define SYS_REBOOT_COLD 1
/* The simulator's (sim_board.c): the board restarts, back in the FIRMWARE() that called in. */
void sys_reboot(int type);
uint32_t boot_diary_boots(void);
const char *fw_version_running_string(void);

void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf);
static struct arch_esf panic_esf;
static void fake_panic(void)
{
	ipsr = 11;
	k_sys_fatal_error_handler(K_ERR_KERNEL_PANIC, &panic_esf);
}
#define k_panic() fake_panic()

struct tfm_ns_fault_service_handler_context {
	bool valid;
	struct {
		uint32_t msp, psp, exc_return, control, cfsr, hfsr, sfsr, bfar, mmfar, sfar, spu_events,
			vectactive;
	} status;
};

struct tfm_ns_fault_service_handler_context *tfm_ns_fault_get_context(void)
{
	return NULL;
}

static unsigned int zephyr_reason;
static struct arch_esf *zephyr_esf;

void __real_z_arm_fault(uint32_t msp, uint32_t psp_at_fault, uint32_t exc_return, _callee_saved_t *callee)
{
	(void)msp;
	(void)psp_at_fault;
	(void)exc_return;
	(void)callee;
	scb.CFSR = 0;
	k_sys_fatal_error_handler(zephyr_reason, zephyr_esf);
}

#include "own_crash.c"
#include "crash_record.c"

static unsigned int version_part(int which)
{
	unsigned int parts[4] = { 0 };

	(void)sscanf(fw_version_running_string(), "%u.%u.%u+%u", &parts[0], &parts[1], &parts[2], &parts[3]);
	return parts[which];
}

/* What a restart clears: the hook's RAM, not the record. */
void sim_own_crash_restart(void)
{
	handling = false;
	asserted = false;
	assert_site = 0;
	ipsr = 0;
	psp = 0;
	memset(&fault, 0, sizeof(fault));
	memset(&scb, 0, sizeof(scb));
}

/* A power-off: the RAM is gone, and what is left fails the record's check. */
void sim_own_crash_power_lost(void)
{
	sim_own_crash_restart();
	memset(&crash, 0xa5, sizeof(crash));
	memset(ram, 0, sizeof(ram));
}

/*
 * An undefined instruction (UDF, __builtin_trap()) in a thread two calls below main's loop: CFSR
 * UNDEFINSTR as it comes in, pc in the code, lr its return into the caller, and that caller's return
 * on the thread's stack. The hook records it and restarts the board: this does not return.
 */
void sim_own_crash_usage_fault(uint32_t pc)
{
	static struct arch_esf esf;
	const uint32_t into_caller = 0x10101u;
	const uint32_t into_main = 0x10201u;
	uint32_t thread_frame = RAM_END - 0x400u;

	memset(&esf, 0, sizeof(esf));
	esf.basic.pc = pc;
	esf.basic.lr = into_caller;
	esf.basic.xpsr = 0x61000000u;
	esf.extra_info.exc_return = 0xffffffbcu;
	esf.extra_info.msp = RAM_END - 0x800u;
	psp = thread_frame;
	/* A BL before each return address. */
	code[(((into_caller & ~1u) - 4) - CODE_START) / 2] = 0xf7ffu;
	code[(((into_caller & ~1u) - 4) - CODE_START) / 2 + 1] = 0xfe9bu;
	code[(((into_main & ~1u) - 4) - CODE_START) / 2] = 0xf7ffu;
	code[(((into_main & ~1u) - 4) - CODE_START) / 2 + 1] = 0xfe9bu;
	for (uint32_t i = 0; i < 5; i++) {
		ram_word(thread_frame + 4 * i, 0xa0a0a000u + i);
	}
	ram_word(thread_frame + 20, esf.basic.lr);
	ram_word(thread_frame + 24, esf.basic.pc);
	ram_word(thread_frame + 28, 0x21000000u);
	ram_word(thread_frame + 0x20, 0x20001234u);
	ram_word(thread_frame + 0x24, into_main);
	ipsr = 6;
	scb.CFSR = 0x10000u;
	zephyr_reason = K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION;
	zephyr_esf = &esf;
	__wrap_z_arm_fault(esf.extra_info.msp, psp, esf.extra_info.exc_return, NULL);
}

/* What the record holds now, for the scenario: valid, sent, lost, pc, and stray reads of the hook. */
void sim_own_crash_peek(bool *valid, bool *sent, unsigned int *lost, uint32_t *pc, int *strays)
{
	*valid = crash_record_valid(&crash);
	*sent = *valid && crash.sent;
	*lost = *valid ? crash.lost : 0;
	*pc = *valid ? crash.pc : 0;
	*strays = stray_reads;
}
