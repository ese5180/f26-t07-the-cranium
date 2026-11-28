/*
 * Host-side tests of src/own/own_crash.c, from 1.22.0: Zephyr's fatal error hook that fills our own crash
 * record. That each boot keeps its first crash, a fault while it is handled (the log's flush, the
 * restart) going straight to the restart; that a failed __ASSERT() is recorded where it failed, not at
 * the svc every assert shares; the reason from IPSR and CFSR, the version and the boot; and the
 * diary's number for a crash before main(). The real file is included, with crash_record.c; what it
 * takes from Zephyr and the CPU is faked here (tests/host/stubs/own_crash/ has empty headers in its
 * place). Where the frame is and what the stack holds are in test_crash_record.c: on the build
 * machine no address fits in the 32 bits the hook reads them as.
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---- fakes of Zephyr and the CPU ------------------------------------------------------------ */

#define CONFIG_ASSERT               1
#define CONFIG_EXTRA_EXCEPTION_INFO 1
#define CONFIG_APP_OWN_CRASH_RECORD 1

#define BUILD_ASSERT(condition, message) _Static_assert(condition, message)
#define IS_ENABLED(option)               (option)
#define ARG_UNUSED(x)                    (void)(x)
#define Z_GENERIC_SECTION(name)

#define K_ERR_CPU_EXCEPTION  0
#define K_ERR_STACK_CHK_FAIL 2
#define K_ERR_KERNEL_OOPS    3
#define K_ERR_KERNEL_PANIC   4

#define APP_VERSION_MAJOR 1
#define APP_VERSION_MINOR 22
#define APP_PATCHLEVEL    0
#define APP_TWEAK         0

/* The overlay's record region and the application's RAM. */
#define DT_NODELABEL(label)                  NODE_##label
#define DT_CHOSEN(chosen)                    NODE_##chosen
#define DT_REG_ADDR(node)                    DT_REG_ADDR_(node)
#define DT_REG_ADDR_(node)                   node##_ADDR
#define DT_REG_SIZE(node)                    DT_REG_SIZE_(node)
#define DT_REG_SIZE_(node)                   node##_SIZE
#define NODE_sram0_ns_crash_record_SIZE      56
#define NODE_zephyr_sram_ADDR                0x2000c000u
#define NODE_zephyr_sram_SIZE                0x63f80u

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

char __text_region_start[4];
char __text_region_end[4];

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
	memset(&scb, 0, sizeof(scb));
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

	restart();
	memset(&crash, 0xa5, sizeof(crash));
	ipsr = 6;
	scb.CFSR = 0x10000u;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &esf);
	CHECK(crash_record_valid(&crash));
	CHECK(crash.reason == CRASH_USAGEFAULT);
	CHECK(crash.version == 0x01160000u);
	CHECK(crash.boot == 12);
	CHECK(crash.pc == 0x1a2b4u);
	CHECK(crash.lr == 0x1a2a1u);
	/* No frame found (no address fits here): Zephyr's copy of the xPSR, and no stack. */
	CHECK(crash.psr == 0x61000000u);
	CHECK(crash.sp == 0);
	CHECK(crash.cfsr == 0x10000u);
	CHECK(log_panics == 1);
	CHECK(reboots == 1);
	CHECK(own_crash_json(json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"boot\":12,\"v\":18219008,\"why\":4,") != NULL);
	CHECK(!own_crash_unnumbered());
}

static void test_a_fault_while_one_is_handled_keeps_the_first(void)
{
	struct arch_esf esf = a_usage_fault();
	struct arch_esf in_the_log = { 0 };
	struct crash_record first;

	restart();
	ipsr = 6;
	scb.CFSR = 0x10000u;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &esf);
	memcpy(&first, &crash, sizeof(first));

	/* The log's flush faults: a hard fault at a pc in the logging code comes back into the hook. */
	in_the_log.basic.pc = 0x5a000u;
	in_the_log.basic.lr = 0x5a101u;
	ipsr = 3;
	scb.CFSR = 0x8200u;
	scb.BFAR = 0x40000000u;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &in_the_log);
	CHECK(memcmp(&first, &crash, sizeof(first)) == 0);
	CHECK(crash.reason == CRASH_USAGEFAULT);
	CHECK(crash.pc == 0x1a2b4u);
	/* Straight to the restart: no second flush of the log. */
	CHECK(log_panics == 1);
	CHECK(reboots == 2);

	/* And so does a fault in the restart itself, as often as it comes. */
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, NULL);
	CHECK(memcmp(&first, &crash, sizeof(first)) == 0);
	CHECK(reboots == 3);

	/* The next boot's first crash takes its place. */
	restart();
	ipsr = 3;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &in_the_log);
	CHECK(crash.reason == CRASH_HARDFAULT);
	CHECK(crash.pc == 0x5a000u);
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

	restart();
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
	restart();
	boots = 0;
	ipsr = 6;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &esf);
	CHECK(crash.boot == 0);
	CHECK(own_crash_unnumbered());
	/* The next boot's diary counts the boot that crashed (boot_diary_begin()). */
	CHECK(own_crash_number(13));
	CHECK(!own_crash_unnumbered());
	CHECK(!own_crash_number(14));
	CHECK(own_crash_json(json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"boot\":13,") != NULL);
	boots = 12;

	/* No record at all: nothing to number, nothing to send. */
	memset(&crash, 0, sizeof(crash));
	CHECK(!own_crash_unnumbered());
	CHECK(!own_crash_number(13));
	CHECK(own_crash_json(json, sizeof(json)) == 0);
}

static void test_the_reason_from_the_exception_and_zephyr(void)
{
	struct arch_esf esf = a_usage_fault();

	/* A stack that ran into its limit. */
	restart();
	ipsr = 6;
	scb.CFSR = CRASH_CFSR_STKOF;
	k_sys_fatal_error_handler(K_ERR_STACK_CHK_FAIL, &esf);
	CHECK(crash.reason == CRASH_STACK_OVERFLOW);

	/* Only IPSR's exception number (its low 9 bits) counts; the fault address is the one CFSR names. */
	restart();
	ipsr = 0x0b000004u;
	scb.CFSR = 0x82u;
	scb.MMFAR = 0x20080000u;
	k_sys_fatal_error_handler(K_ERR_CPU_EXCEPTION, &esf);
	CHECK(crash.reason == CRASH_MEMMANAGE);
	CHECK(crash.far == 0x20080000u);

	/* No registers at all: a record still, with what the hook has. */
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
	test_a_fault_while_one_is_handled_keeps_the_first();
	test_an_assert_is_recorded_where_it_failed();
	test_a_crash_before_main_gets_its_boot_from_the_next();
	test_the_reason_from_the_exception_and_zephyr();

	printf("own_crash_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
