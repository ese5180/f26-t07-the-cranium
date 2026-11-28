/*
 * Host-side tests of src/own/crash_record.c, from 1.22.0: our own record of a crash, which Zephyr's
 * fatal error hook (src/own/own_crash.c) fills in RAM that outlives the reset and the diary's report
 * sends to the shadow. Its layout (every image from 1.22.0 reads what another left), the check that
 * keeps an older image's leftovers from being taken for a record, which words of the stack are taken
 * for return addresses, why it says the board crashed, and the JSON the cloud reads. The real file is
 * included; the code it asks about is a fake.
 */

#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "crash_record.c"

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

#define CHECK_TEXT(got, want)                                                                \
	do {                                                                                 \
		checks++;                                                                    \
		if (strcmp((got), (want)) != 0) {                                           \
			failures++;                                                          \
			printf("FAIL %s:%d:\n  got  %s\n  want %s\n", __FILE__, __LINE__, (got), \
			       (want));                                                      \
		}                                                                            \
	} while (0)

#define ARRAY_SIZE(a) (sizeof(a) / sizeof((a)[0]))

/* The image's code, for the fake: [0x10000, 0xf0000). */
#define CODE_START 0x10000u
#define CODE_END   0xf0000u

/* A BL (two halfwords) and a BLX r3 (in the high half), as code_before() hands them over. */
#define BEFORE_BL  (0xf7ffu | (0xfe9bu << 16))
#define BEFORE_BLX (0x4618u | (0x4798u << 16))
/* A push and a mov: no call. */
#define BEFORE_NONE (0xb580u | (0x4603u << 16))

static const struct {
	uint32_t address;
	uint32_t before;
} code[] = {
	{ 0x1a2a0u, BEFORE_BL },  { 0x1b000u, BEFORE_BLX }, { 0x1c010u, BEFORE_BL },
	{ 0x1d020u, BEFORE_BL },  { 0x1e030u, BEFORE_BL },  { 0x1f040u, BEFORE_NONE },
	{ 0x20050u, BEFORE_BL },
};

static int asked;

static uint32_t code_before(uint32_t address)
{
	asked++;
	CHECK(address >= CODE_START && address < CODE_END);
	for (size_t i = 0; i < ARRAY_SIZE(code); i++) {
		if (code[i].address == address) {
			return code[i].before;
		}
	}
	return 0;
}

static struct crash_input an_input(const uint32_t *stack, size_t words)
{
	struct crash_input input = {
		.reason = CRASH_USAGEFAULT,
		.version = (1u << 24) | (22u << 16) | (0u << 8) | 0u,
		.boot = 12,
		.pc = 0x1a2b4u,
		.lr = 0x1a2a1u,
		.sp = 0x2003f1c0u,
		.stack = stack,
		.stack_words = words,
		.psr = 0x61000000u,
		.cfsr = 0x10000u,
		.mmfar = 0xdeadbeefu,
		.bfar = 0xfeedfaceu,
		.code_start = CODE_START,
		.code_end = CODE_END,
		.code_before = code_before,
	};
	return input;
}

static void test_the_layout_is_the_same_in_every_image(void)
{
	/* The region is 56 bytes, and an image reads what another left there: never move a field. */
	CHECK(sizeof(struct crash_record) == 56);
	CHECK(offsetof(struct crash_record, magic) == 0);
	CHECK(offsetof(struct crash_record, format) == 4);
	CHECK(offsetof(struct crash_record, reason) == 5);
	CHECK(offsetof(struct crash_record, check) == 6);
	CHECK(offsetof(struct crash_record, version) == 8);
	CHECK(offsetof(struct crash_record, boot) == 12);
	CHECK(offsetof(struct crash_record, pc) == 16);
	CHECK(offsetof(struct crash_record, lr) == 20);
	CHECK(offsetof(struct crash_record, sp) == 24);
	CHECK(offsetof(struct crash_record, psr) == 28);
	CHECK(offsetof(struct crash_record, cfsr) == 32);
	CHECK(offsetof(struct crash_record, far) == 36);
	CHECK(offsetof(struct crash_record, frames) == 40);
	CHECK(CRASH_RECORD_MAGIC == 0x48535243u);
	CHECK(memcmp(&(uint32_t){ CRASH_RECORD_MAGIC }, "CRSH", 4) == 0);
}

static void test_a_record_is_filled_in(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);

	memset(&record, 0xa5, sizeof(record));
	crash_record_fill(&record, &input);
	CHECK(crash_record_valid(&record));
	CHECK(record.magic == CRASH_RECORD_MAGIC);
	CHECK(record.format == CRASH_RECORD_FORMAT);
	CHECK(record.reason == CRASH_USAGEFAULT);
	CHECK(record.version == 0x01160000u);
	CHECK(record.boot == 12);
	CHECK(record.pc == 0x1a2b4u);
	CHECK(record.lr == 0x1a2a1u);
	CHECK(record.sp == 0x2003f1c0u);
	CHECK(record.psr == 0x61000000u);
	CHECK(record.cfsr == 0x10000u);
	/* Neither MMARVALID nor BFARVALID: no address. */
	CHECK(record.far == 0);
	/* No stack: no frames, and the code is never asked about. */
	for (size_t i = 0; i < CRASH_RECORD_FRAMES; i++) {
		CHECK(record.frames[i] == 0);
	}
}

static void test_the_fault_address_is_the_one_cfsr_names(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);

	input.cfsr = 0x82u; /* MMARVALID and DACCVIOL */
	crash_record_fill(&record, &input);
	CHECK(record.far == 0xdeadbeefu);

	input.cfsr = 0x8200u; /* BFARVALID and PRECISERR */
	crash_record_fill(&record, &input);
	CHECK(record.far == 0xfeedfaceu);

	input.cfsr = 0x8282u; /* both: the MemManage one, which comes first */
	crash_record_fill(&record, &input);
	CHECK(record.far == 0xdeadbeefu);
}

static void test_a_reason_out_of_range_is_unknown(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);

	input.reason = CRASH_REASONS + 3;
	crash_record_fill(&record, &input);
	CHECK(record.reason == CRASH_UNKNOWN);
	CHECK(crash_record_valid(&record));
}

static void test_return_addresses_from_the_stack(void)
{
	const uint32_t stack[] = {
		0x00000000u, /* nothing */
		0x1a2a1u,    /* lr again: lr has it already */
		0x2003f200u, /* a stack address */
		0x1a2a0u,    /* into the code, but no Thumb bit: data */
		0xf0001u,    /* odd, just past the code */
		0x1f041u,    /* into the code after a push, not a call */
		0x1b001u,    /* after a BLX: the first frame */
		0x1b001u,    /* the same again, right after: a frame saved twice */
		0x1c011u,    /* after a BL */
		0x12345u,    /* odd, in the code, nothing known before it */
		0x1d021u,    /* after a BL */
		0x1e031u,    /* after a BL: the fourth */
		0x20051u,    /* a fifth: no room */
	};
	struct crash_record record;
	struct crash_input input = an_input(stack, ARRAY_SIZE(stack));

	asked = 0;
	crash_record_fill(&record, &input);
	CHECK(record.frames[0] == 0x1b001u);
	CHECK(record.frames[1] == 0x1c011u);
	CHECK(record.frames[2] == 0x1d021u);
	CHECK(record.frames[3] == 0x1e031u);
	CHECK(crash_record_valid(&record));
	/* Only what is odd and in the code is looked up, and nothing after the fourth frame. */
	CHECK(asked == 7);
}

static void test_the_scan_stops_at_its_limit(void)
{
	uint32_t stack[CRASH_RECORD_SCAN_WORDS + 8];
	struct crash_record record;
	struct crash_input input = an_input(stack, ARRAY_SIZE(stack));

	memset(stack, 0, sizeof(stack));
	stack[CRASH_RECORD_SCAN_WORDS - 1] = 0x1c011u;
	stack[CRASH_RECORD_SCAN_WORDS] = 0x1d021u;
	crash_record_fill(&record, &input);
	CHECK(record.frames[0] == 0x1c011u);
	CHECK(record.frames[1] == 0);

	/* And at the end of the RAM it was given, which may come first. */
	input.stack_words = CRASH_RECORD_SCAN_WORDS - 1;
	crash_record_fill(&record, &input);
	CHECK(record.frames[0] == 0);
}

static void test_no_code_reader_takes_no_frames(void)
{
	const uint32_t stack[] = { 0x1c011u, 0x1d021u };
	struct crash_record record;
	struct crash_input input = an_input(stack, ARRAY_SIZE(stack));

	input.code_before = NULL;
	crash_record_fill(&record, &input);
	CHECK(record.frames[0] == 0);
	CHECK(crash_record_valid(&record));
}

static void test_calls(void)
{
	/* BL with every sign and J bit. */
	CHECK(crash_is_call(0xf000u | (0xd000u << 16)));
	CHECK(crash_is_call(0xf7ffu | (0xffffu << 16)));
	CHECK(crash_is_call(BEFORE_BL));
	/* BLX r0 to BLX lr. */
	CHECK(crash_is_call(0x0000u | (0x4780u << 16)));
	CHECK(crash_is_call(0x0000u | (0x47f0u << 16)));
	CHECK(crash_is_call(BEFORE_BLX));
	/* BX lr is a return, not a call; B.W is a branch; a push, a mov, nothing. */
	CHECK(!crash_is_call(0x0000u | (0x4770u << 16)));
	CHECK(!crash_is_call(0xf000u | (0x9000u << 16)));
	CHECK(!crash_is_call(0xf000u | (0xb800u << 16)));
	CHECK(!crash_is_call(BEFORE_NONE));
	CHECK(!crash_is_call(0));
	CHECK(!crash_is_call(0xffffffffu));
}

static void test_the_check_finds_any_change(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);
	uint8_t *bytes = (uint8_t *)&record;

	crash_record_fill(&record, &input);
	CHECK(crash_record_valid(&record));
	for (size_t i = 0; i < sizeof(record); i++) {
		for (unsigned int bit = 0; bit < 8; bit++) {
			bytes[i] ^= (uint8_t)(1u << bit);
			CHECK(!crash_record_valid(&record));
			bytes[i] ^= (uint8_t)(1u << bit);
		}
	}
	CHECK(crash_record_valid(&record));
}

static void test_what_an_older_image_left_is_no_record(void)
{
	struct crash_record record;

	/* RAM after a power-on, the heap's end marker of an older image, a coredump that ran over. */
	memset(&record, 0, sizeof(record));
	CHECK(!crash_record_valid(&record));
	memset(&record, 0xff, sizeof(record));
	CHECK(!crash_record_valid(&record));
	memset(&record, 0x5a, sizeof(record));
	CHECK(!crash_record_valid(&record));

	/* The magic alone is not enough: the check must hold too. */
	memset(&record, 0, sizeof(record));
	record.magic = CRASH_RECORD_MAGIC;
	record.format = CRASH_RECORD_FORMAT;
	CHECK(!crash_record_valid(&record));

	/* A later format, which this image cannot read, is not one either. */
	crash_record_fill(&record, &(struct crash_input){ .reason = CRASH_PANIC });
	record.format = CRASH_RECORD_FORMAT + 1;
	record.check = crash_record_check(&record);
	CHECK(!crash_record_valid(&record));
}

static void test_the_reasons_keep_their_numbers(void)
{
	/* The cloud has the same list by number (cloud/api/src/lib/crash.mjs): never renumber one. */
	CHECK(CRASH_UNKNOWN == 0);
	CHECK(CRASH_HARDFAULT == 1);
	CHECK(CRASH_MEMMANAGE == 2);
	CHECK(CRASH_BUSFAULT == 3);
	CHECK(CRASH_USAGEFAULT == 4);
	CHECK(CRASH_ASSERT == 5);
	CHECK(CRASH_PANIC == 6);
	CHECK(CRASH_WATCHDOG == 7);
	CHECK(CRASH_STACK_OVERFLOW == 8);
	CHECK(CRASH_NMI == 9);
	CHECK(CRASH_OUT_OF_MEMORY == 10);
	CHECK(CRASH_REASONS == 11);
	/* The JSON's ten words are the record's last ten, pc first. */
	CHECK(offsetof(struct crash_record, pc) + CRASH_RECORD_WORDS * sizeof(uint32_t) ==
	      sizeof(struct crash_record));
}

static void test_the_json(void)
{
	const uint32_t stack[] = { 0x1b001u, 0x1c011u };
	struct crash_record record;
	struct crash_input input = an_input(stack, ARRAY_SIZE(stack));
	char json[CRASH_RECORD_JSON_MAX];
	char want[CRASH_RECORD_JSON_MAX];
	int len;

	crash_record_fill(&record, &input);
	len = crash_record_json(&record, json, sizeof(json));
	/* 1.22.0+0 is 0x01160000; pc, lr, sp, psr, cfsr, far, then the two frames found and two zeros. */
	snprintf(want, sizeof(want),
		 "{\"crash\":{\"f\":1,\"boot\":12,\"v\":%u,\"why\":4,\"r\":[%u,%u,%u,%u,%u,0,%u,%u,0,0]}}",
		 0x01160000u, 0x1a2b4u, 0x1a2a1u, 0x2003f1c0u, 0x61000000u, 0x10000u, 0x1b001u, 0x1c011u);
	CHECK_TEXT(json, want);
	CHECK_TEXT(json, "{\"crash\":{\"f\":1,\"boot\":12,\"v\":18219008,\"why\":4,\"r\":[107188,107169,"
			 "537129408,1627389952,65536,0,110593,114705,0,0]}}");
	CHECK(len == (int)strlen(json));

	/* Nothing found and nothing read: zeros. */
	crash_record_fill(&record, &(struct crash_input){ .reason = CRASH_ASSERT, .boot = 1 });
	len = crash_record_json(&record, json, sizeof(json));
	CHECK_TEXT(json, "{\"crash\":{\"f\":1,\"boot\":1,\"v\":0,\"why\":5,\"r\":[0,0,0,0,0,0,0,0,0,0]}}");
	CHECK(len > 0);
}

static void test_the_longest_json_fits(void)
{
	struct crash_record record;
	char json[CRASH_RECORD_JSON_MAX];
	int len;

	memset(&record, 0xff, sizeof(record));
	record.format = 255;
	record.reason = 255;
	len = crash_record_json(&record, json, sizeof(json));
	CHECK(len > 0);
	CHECK((size_t)len + 1 == CRASH_RECORD_JSON_MAX);
	CHECK(strstr(json, "\"boot\":4294967295,\"v\":4294967295,\"why\":255") != NULL);

	/* One byte short: nothing half-written is taken for JSON. */
	CHECK(crash_record_json(&record, json, sizeof(json) - 1) == -1);
	CHECK(crash_record_json(&record, json, 10) == -1);
}

/* Zephyr's reasons, as <zephyr/fatal_types.h> numbers them (own_crash.c checks the copy). */
#define K_ERR_CPU_EXCEPTION  0
#define K_ERR_SPURIOUS_IRQ   1
#define K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION 39

static void test_why_it_crashed(void)
{
	/* The exception being handled says what fault it was. */
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_HARDFAULT);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_MEMMANAGE, 0x82u, false) == CRASH_MEMMANAGE);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_BUSFAULT, 0x8200u, false) == CRASH_BUSFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, CRASH_VECTOR_USAGEFAULT, 0x10000u, false) ==
	      CRASH_USAGEFAULT);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_NMI, 0, false) == CRASH_NMI);
	/* A usage fault escalated to a hard fault is still a hard fault, as Memfault says it. */
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_HARDFAULT, 0x10000u, false) == CRASH_HARDFAULT);

	/* A stack that ran into its limit, whether Zephyr or CFSR says it. */
	CHECK(crash_reason_of(CRASH_ZEPHYR_STACK_CHK_FAIL, CRASH_VECTOR_USAGEFAULT, CRASH_CFSR_STKOF, false) ==
	      CRASH_STACK_OVERFLOW);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_USAGEFAULT, CRASH_CFSR_STKOF, false) ==
	      CRASH_STACK_OVERFLOW);
	CHECK(crash_reason_of(CRASH_ZEPHYR_STACK_CHK_FAIL, 11, 0, false) == CRASH_STACK_OVERFLOW);

	/* k_panic() and k_oops() come through the SVC (11); a failed __ASSERT() is k_panic() after it. */
	CHECK(crash_reason_of(CRASH_ZEPHYR_KERNEL_PANIC, 11, 0, false) == CRASH_PANIC);
	CHECK(crash_reason_of(CRASH_ZEPHYR_KERNEL_OOPS, 11, 0, false) == CRASH_PANIC);
	CHECK(crash_reason_of(CRASH_ZEPHYR_KERNEL_PANIC, 11, 0, true) == CRASH_ASSERT);
	/* An assert that overflowed the stack on its way down is the overflow. */
	CHECK(crash_reason_of(CRASH_ZEPHYR_STACK_CHK_FAIL, CRASH_VECTOR_USAGEFAULT, 0, true) ==
	      CRASH_STACK_OVERFLOW);

	/* Anything else: unknown, never a number the cloud does not have. */
	CHECK(crash_reason_of(K_ERR_SPURIOUS_IRQ, 16 + 5, 0, false) == CRASH_UNKNOWN);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, 0, 0, false) == CRASH_UNKNOWN);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, 7, 0, false) == CRASH_UNKNOWN);
	for (uint32_t vector = 0; vector < 512; vector++) {
		CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, vector, 0, false) < CRASH_REASONS);
	}
}

int main(void)
{
	test_the_layout_is_the_same_in_every_image();
	test_a_record_is_filled_in();
	test_the_fault_address_is_the_one_cfsr_names();
	test_a_reason_out_of_range_is_unknown();
	test_return_addresses_from_the_stack();
	test_the_scan_stops_at_its_limit();
	test_no_code_reader_takes_no_frames();
	test_calls();
	test_the_check_finds_any_change();
	test_what_an_older_image_left_is_no_record();
	test_the_reasons_keep_their_numbers();
	test_the_json();
	test_the_longest_json_fits();
	test_why_it_crashed();

	printf("crash_record_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
