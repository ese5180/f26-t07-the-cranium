/*
 * Host-side tests of src/own/crash_record.c, from 1.22.4: our own record of a crash, which Zephyr's
 * fatal error hook (src/own/own_crash.c) fills in RAM that outlives the reset and the diary's report
 * sends to the shadow. Its layout (every image from 1.22.4 reads what another left), the check that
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
	/* Never below the code's first call: the handler would read below the image to get it. */
	CHECK(address >= CODE_START + 4 && address < CODE_END);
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
		.version = (1u << 24) | (22u << 16) | (4u << 8) | 0u,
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
	/* The region is 60 bytes, and an image reads what another left there: never move a field. */
	CHECK(sizeof(struct crash_record) == 60);
	CHECK(offsetof(struct crash_record, magic) == 0);
	CHECK(offsetof(struct crash_record, format) == 4);
	CHECK(offsetof(struct crash_record, reason) == 5);
	CHECK(offsetof(struct crash_record, check) == 6);
	CHECK(offsetof(struct crash_record, version) == 8);
	CHECK(offsetof(struct crash_record, boot) == 12);
	CHECK(offsetof(struct crash_record, sent) == 16);
	CHECK(offsetof(struct crash_record, lost) == 17);
	CHECK(offsetof(struct crash_record, spare) == 18);
	CHECK(offsetof(struct crash_record, pc) == 20);
	CHECK(offsetof(struct crash_record, lr) == 24);
	CHECK(offsetof(struct crash_record, sp) == 28);
	CHECK(offsetof(struct crash_record, psr) == 32);
	CHECK(offsetof(struct crash_record, cfsr) == 36);
	CHECK(offsetof(struct crash_record, far) == 40);
	CHECK(offsetof(struct crash_record, frames) == 44);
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
	CHECK(record.version == 0x01160400u);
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

	/* A SecureFault's cfsr is SFSR: its SFARVALID (bit 6) names SFAR, and its LSERR (bit 7) is no MMARVALID. */
	input.reason = CRASH_SECUREFAULT;
	input.sfar = 0x00f00000u;
	input.cfsr = 0x48u; /* SFARVALID and AUVIOL */
	crash_record_fill(&record, &input);
	CHECK(record.cfsr == 0x48u);
	CHECK(record.far == 0x00f00000u);
	input.cfsr = 0x88u; /* LSERR and AUVIOL, no address */
	crash_record_fill(&record, &input);
	CHECK(record.far == 0);
	input.cfsr = 0x8000u; /* bit 15 means nothing in SFSR */
	crash_record_fill(&record, &input);
	CHECK(record.far == 0);
	/* And the other way: a bus fault's bit 6 says nothing of an address. */
	input.reason = CRASH_BUSFAULT;
	input.cfsr = 0x40u;
	crash_record_fill(&record, &input);
	CHECK(record.far == 0);
}

static void test_what_tfm_kept_of_a_fault(void)
{
	struct crash_input input = an_input(NULL, 0);
	uint32_t vector = 3;

	/* A bus fault TF-M took (BusFault, 5): its CFSR and BFAR, which the non-secure reads have as 0. */
	input.cfsr = 0;
	crash_input_tfm(&input, &vector, 5, 0x8200u, 0x48u, 0x11u, 0x40001000u, 0x22u);
	CHECK(vector == 5);
	CHECK(input.cfsr == 0x8200u);
	CHECK(input.mmfar == 0x11u);
	CHECK(input.bfar == 0x40001000u);
	CHECK(input.sfar == 0x22u);

	/* A SecureFault (7): SFSR in place of CFSR. */
	crash_input_tfm(&input, &vector, 7, 0x8200u, 0x48u, 0x11u, 0x40001000u, 0x22u);
	CHECK(vector == 7);
	CHECK(input.cfsr == 0x48u);
	CHECK(input.sfar == 0x22u);

	/* The SPU's interrupt (16 + 3), and only the vector's 9 bits of VECTACTIVE. */
	crash_input_tfm(&input, &vector, 0xfe00u | 19u, 0x1u, 0x48u, 0, 0, 0);
	CHECK(vector == 19);
	CHECK(input.cfsr == 0x1u);
}

static void test_an_unsent_record_is_kept(void)
{
	struct crash_record record;
	struct crash_input first = an_input(NULL, 0);
	struct crash_input second = an_input(NULL, 0);
	char json[CRASH_RECORD_JSON_MAX];

	second.pc = 0x5a000u;
	second.boot = 13;

	/* Nothing there yet: the crash takes the region. */
	memset(&record, 0, sizeof(record));
	CHECK(crash_record_take(&record, &first));
	CHECK(crash_record_valid(&record));
	CHECK(record.sent == 0);
	CHECK(record.lost == 0);

	/* Not sent yet: the next crash only counts itself, and the first stays whole. */
	CHECK(!crash_record_take(&record, &second));
	CHECK(crash_record_valid(&record));
	CHECK(record.pc == 0x1a2b4u);
	CHECK(record.boot == 12);
	CHECK(record.lost == 1);
	CHECK(crash_record_json(&record, json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"why\":4,\"lost\":1,\"r\":[107188,") != NULL);

	/* A loop of them: at most 255. */
	for (int i = 0; i < 300; i++) {
		CHECK(!crash_record_take(&record, &second));
	}
	CHECK(record.lost == 255);
	CHECK(crash_record_valid(&record));

	/* Once AWS IoT has it, the next crash takes its place, with nothing lost. */
	CHECK(crash_record_sent(&record));
	CHECK(record.sent == 1);
	CHECK(crash_record_valid(&record));
	CHECK(!crash_record_sent(&record));
	CHECK(crash_record_take(&record, &second));
	CHECK(record.pc == 0x5a000u);
	CHECK(record.boot == 13);
	CHECK(record.sent == 0);
	CHECK(record.lost == 0);
	CHECK(crash_record_json(&record, json, sizeof(json)) > 0);
	CHECK(strstr(json, "\"why\":4,\"lost\":0,\"r\":[") != NULL);

	/* What is no record is taken over at once, and is never "sent". */
	memset(&record, 0x5a, sizeof(record));
	CHECK(!crash_record_sent(&record));
	CHECK(crash_record_take(&record, &first));
	CHECK(record.pc == 0x1a2b4u);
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
		0x10001u,    /* odd, the code's first halfword: nothing can be before it */
		0x10003u,    /* odd, its second: no room for a call before it either */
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
	/* BLX of an immediate (11 J1 0 J2) goes to Arm state, which a Cortex-M never runs: not a call. */
	CHECK(!crash_is_call(0xf000u | (0xc000u << 16)));
	CHECK(!crash_is_call(0xf7ffu | (0xefffu << 16)));
	CHECK(!crash_is_call(0xf000u | (0xe800u << 16)));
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

	/* A whole record, its check right, under another magic: not one. */
	crash_record_fill(&record, &(struct crash_input){ .reason = CRASH_PANIC, .boot = 3 });
	record.magic = CRASH_RECORD_MAGIC ^ 1u;
	record.check = crash_record_check(&record);
	CHECK(!crash_record_valid(&record));
	record.magic = 0;
	record.check = crash_record_check(&record);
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
	/* 7 and 10 are never used, and nothing gives them out. */
	CHECK(CRASH_STACK_OVERFLOW == 8);
	CHECK(CRASH_NMI == 9);
	CHECK(CRASH_SECUREFAULT == 11);
	CHECK(CRASH_REASONS == 12);
	for (unsigned int zephyr = 0; zephyr < 64; zephyr++) {
		for (uint32_t vector = 0; vector < 32; vector++) {
			enum crash_reason why = crash_reason_of(zephyr, vector, vector * 0x111111u, vector & 1);

			CHECK(why != 7 && why != 10);
		}
	}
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
	/* 1.22.4+0 is 0x01160400; pc, lr, sp, psr, cfsr, far, then the two frames found and two zeros. */
	snprintf(want, sizeof(want),
		 "{\"crash\":{\"f\":1,\"boot\":12,\"v\":%u,\"why\":4,\"lost\":0,\"r\":[%u,%u,%u,%u,%u,0,%u,%u,0,0]}}",
		 0x01160400u, 0x1a2b4u, 0x1a2a1u, 0x2003f1c0u, 0x61000000u, 0x10000u, 0x1b001u, 0x1c011u);
	CHECK_TEXT(json, want);
	CHECK_TEXT(json, "{\"crash\":{\"f\":1,\"boot\":12,\"v\":18220032,\"why\":4,\"lost\":0,\"r\":[107188,107169,"
			 "537129408,1627389952,65536,0,110593,114705,0,0]}}");
	CHECK(len == (int)strlen(json));

	/* Nothing found and nothing read: zeros. */
	crash_record_fill(&record, &(struct crash_input){ .reason = CRASH_ASSERT, .boot = 1 });
	len = crash_record_json(&record, json, sizeof(json));
	CHECK_TEXT(json, "{\"crash\":{\"f\":1,\"boot\":1,\"v\":0,\"why\":5,\"lost\":0,\"r\":[0,0,0,0,0,0,0,0,0,0]}}");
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
	CHECK(strstr(json, "\"boot\":4294967295,\"v\":4294967295,\"why\":255,\"lost\":255,") != NULL);

	/* One byte short: nothing half-written is taken for JSON. */
	CHECK(crash_record_json(&record, json, sizeof(json) - 1) == -1);
	CHECK(crash_record_json(&record, json, 10) == -1);
}

/* Zephyr's reasons, as <zephyr/fatal_types.h> and <zephyr/arch/arm/arch.h> number them (own_crash.c checks the copy). */
#define K_ERR_CPU_EXCEPTION                   0
#define K_ERR_SPURIOUS_IRQ                    1
#define K_ERR_ARM_MEM_GENERIC                 16
#define K_ERR_ARM_MEM_DATA_ACCESS             19
#define K_ERR_ARM_MEM_FP_LAZY_STATE_PRESERVATION 21
#define K_ERR_ARM_BUS_GENERIC                 22
#define K_ERR_ARM_BUS_PRECISE_DATA_BUS        25
#define K_ERR_ARM_BUS_FP_LAZY_STATE_PRESERVATION 28
#define K_ERR_ARM_USAGE_GENERIC               29
#define K_ERR_ARM_USAGE_STACK_OVERFLOW        32
#define K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION 36
#define K_ERR_ARM_SECURE_GENERIC              37
#define K_ERR_ARM_SECURE_ATTRIBUTION_UNIT     41
#define K_ERR_ARM_SECURE_LAZY_STATE_ERROR     44
#define K_ERR_ARM_UNDEFINED_INSTRUCTION       45

static void test_why_it_crashed(void)
{
	/* The exception being handled says what fault it was. */
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_HARDFAULT);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_MEMMANAGE, 0x82u, false) == CRASH_MEMMANAGE);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_BUSFAULT, 0x8200u, false) == CRASH_BUSFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, CRASH_VECTOR_USAGEFAULT, 0x10000u, false) ==
	      CRASH_USAGEFAULT);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_NMI, 0, false) == CRASH_NMI);
	/* A hard fault with no class from Zephyr (a vector read) is a hard fault. */
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_HARDFAULT, 0x10000u, false) == CRASH_HARDFAULT);

	/*
	 * Zephyr's class, which it read from CFSR before it cleared it, comes before the exception: a fault
	 * that escalated to a hard fault (IPSR 3) keeps its class, and so does one TF-M passed on, with
	 * IPSR its own vector (a SecureFault 7, the SPU 19). Each range at both ends.
	 */
	CHECK(crash_reason_of(K_ERR_ARM_MEM_GENERIC, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_MEMMANAGE);
	CHECK(crash_reason_of(K_ERR_ARM_MEM_FP_LAZY_STATE_PRESERVATION, CRASH_VECTOR_MEMMANAGE, 0, false) ==
	      CRASH_MEMMANAGE);
	CHECK(crash_reason_of(K_ERR_ARM_MEM_DATA_ACCESS, 16 + 3, 0, false) == CRASH_MEMMANAGE);
	CHECK(crash_reason_of(K_ERR_ARM_BUS_GENERIC, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_BUSFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_BUS_PRECISE_DATA_BUS, CRASH_VECTOR_BUSFAULT, 0, false) == CRASH_BUSFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_BUS_FP_LAZY_STATE_PRESERVATION, 0, 0, false) == CRASH_BUSFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_USAGE_GENERIC, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_USAGEFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_USAGE_UNDEFINED_INSTRUCTION, CRASH_VECTOR_HARDFAULT, 0x10000u, false) ==
	      CRASH_USAGEFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_SECURE_GENERIC, CRASH_VECTOR_SECUREFAULT, 0, false) == CRASH_SECUREFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_SECURE_ATTRIBUTION_UNIT, CRASH_VECTOR_SECUREFAULT, 0x48u, false) ==
	      CRASH_SECUREFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_SECURE_ATTRIBUTION_UNIT, 16 + 3, 0, false) == CRASH_SECUREFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_SECURE_LAZY_STATE_ERROR, CRASH_VECTOR_HARDFAULT, 0, false) ==
	      CRASH_SECUREFAULT);
	/* Past the classes (the A and R profiles' reasons): the exception again. */
	CHECK(crash_reason_of(K_ERR_ARM_UNDEFINED_INSTRUCTION, CRASH_VECTOR_HARDFAULT, 0, false) == CRASH_HARDFAULT);
	CHECK(crash_reason_of(K_ERR_ARM_UNDEFINED_INSTRUCTION, 0, 0, false) == CRASH_UNKNOWN);
	CHECK(crash_reason_of(K_ERR_ARM_MEM_GENERIC - 1, CRASH_VECTOR_BUSFAULT, 0, false) == CRASH_BUSFAULT);
	/* A SecureFault with no class, by its vector. */
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_SECUREFAULT, 0, false) == CRASH_SECUREFAULT);

	/* A stack that ran into its limit, whether Zephyr or CFSR says it. */
	CHECK(crash_reason_of(CRASH_ZEPHYR_STACK_CHK_FAIL, CRASH_VECTOR_USAGEFAULT, CRASH_CFSR_STKOF, false) ==
	      CRASH_STACK_OVERFLOW);
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, CRASH_VECTOR_USAGEFAULT, CRASH_CFSR_STKOF, false) ==
	      CRASH_STACK_OVERFLOW);
	CHECK(crash_reason_of(CRASH_ZEPHYR_STACK_CHK_FAIL, 11, 0, false) == CRASH_STACK_OVERFLOW);
	/* Zephyr's own usage-fault reason for it, without the stack guard's K_ERR_STACK_CHK_FAIL. */
	CHECK(crash_reason_of(K_ERR_ARM_USAGE_STACK_OVERFLOW, CRASH_VECTOR_USAGEFAULT, 0, false) ==
	      CRASH_STACK_OVERFLOW);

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
	CHECK(crash_reason_of(K_ERR_CPU_EXCEPTION, 8, 0, false) == CRASH_UNKNOWN);
	for (unsigned int zephyr = 0; zephyr < 64; zephyr++) {
		for (uint32_t vector = 0; vector < 512; vector++) {
			CHECK(crash_reason_of(zephyr, vector, 0, false) < CRASH_REASONS);
		}
	}
}


static void test_an_assert_is_where_it_failed(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);

	/* The exception is at the svc in assert_post_action(), the same for every assert. */
	input.reason = CRASH_ASSERT;
	input.pc = 0x3bb42u;
	input.lr = 0x2c4f7u;
	input.assert_site = 0x2c4f7u;
	crash_record_fill(&record, &input);
	CHECK(record.pc == 0x2c4f6u);
	CHECK(record.lr == 0x2c4f7u);
	CHECK(crash_record_valid(&record));

	/* Two asserts in two places are two pcs. */
	input.assert_site = 0x41a03u;
	crash_record_fill(&record, &input);
	CHECK(record.pc == 0x41a02u);

	/* No site known: the exception's pc. */
	input.assert_site = 0;
	crash_record_fill(&record, &input);
	CHECK(record.pc == 0x3bb42u);

	/* Only an assert: a site left from an assert of no consequence does not move a fault. */
	input.reason = CRASH_STACK_OVERFLOW;
	input.assert_site = 0x41a03u;
	crash_record_fill(&record, &input);
	CHECK(record.pc == 0x3bb42u);
	input.reason = CRASH_PANIC;
	crash_record_fill(&record, &input);
	CHECK(record.pc == 0x3bb42u);
}

static void test_a_crash_before_the_diary_gets_its_boot_later(void)
{
	struct crash_record record;
	struct crash_input input = an_input(NULL, 0);

	/* A crash in a driver's start, before main() began the diary. */
	input.boot = 0;
	crash_record_fill(&record, &input);
	CHECK(record.boot == 0);
	CHECK(crash_record_number(&record, 13));
	CHECK(record.boot == 13);
	CHECK(crash_record_valid(&record));
	/* It has its number now: the next boots leave it alone. */
	CHECK(!crash_record_number(&record, 14));
	CHECK(record.boot == 13);

	/* A crash with a boot already, none to give, and no record: nothing changes. */
	input.boot = 12;
	crash_record_fill(&record, &input);
	CHECK(!crash_record_number(&record, 13));
	CHECK(record.boot == 12);
	input.boot = 0;
	crash_record_fill(&record, &input);
	CHECK(!crash_record_number(&record, 0));
	CHECK(record.boot == 0);
	memset(&record, 0, sizeof(record));
	CHECK(!crash_record_number(&record, 13));
	CHECK(!crash_record_valid(&record));
}

/* The application's RAM, for the frame: 64 words of it at RAM_BASE. */
#define RAM_BASE 0x20001000u
#define RAM_WORDS 64
#define RAM_END  (RAM_BASE + RAM_WORDS * 4)
#define EXC_RETURN_THREAD    0xffffffbcu /* SPSEL, standard frame */
#define EXC_RETURN_ISR       0xffffffb8u /* main stack, standard frame */
#define EXC_RETURN_THREAD_FP 0xffffffacu /* SPSEL, with the FP registers */

static void test_the_frame_is_on_the_stack_exc_return_names(void)
{
	/* A thread's on the process stack, an interrupt's on the main stack. */
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE + 0x40, RAM_BASE + 0x80, RAM_BASE, RAM_END) ==
	      RAM_BASE + 0x40);
	CHECK(crash_frame_at(EXC_RETURN_ISR, RAM_BASE + 0x40, RAM_BASE + 0x80, RAM_BASE, RAM_END) ==
	      RAM_BASE + 0x80);
	/* The whole frame in the RAM: its first word at the start, its last at the end. */
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE, 0, RAM_BASE, RAM_END) == RAM_BASE);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_END - 32, 0, RAM_BASE, RAM_END) == RAM_END - 32);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_END - 28, 0, RAM_BASE, RAM_END) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE - 4, 0, RAM_BASE, RAM_END) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_END, 0, RAM_BASE, RAM_END) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, 0, 0, RAM_BASE, RAM_END) == 0);
	/* A stack pointer that is no stack pointer: unaligned, or so high that adding the frame wraps. */
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE + 0x42, 0, RAM_BASE, RAM_END) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, 0xfffffff0u, 0, RAM_BASE, RAM_END) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, 0xfffffff0u, 0, RAM_BASE, 0xfffffffcu) == 0);
	/* The oops path of Zephyr leaves msp 0: an interrupt's panic then has no frame. */
	CHECK(crash_frame_at(EXC_RETURN_ISR, RAM_BASE + 0x40, 0, RAM_BASE, RAM_END) == 0);
	/* RAM too small for a frame, or none. */
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE, 0, RAM_BASE, RAM_BASE + 28) == 0);
	CHECK(crash_frame_at(EXC_RETURN_THREAD, RAM_BASE, 0, RAM_END, RAM_BASE) == 0);
}

static void test_the_stack_pointer_before_the_exception(void)
{
	static uint32_t ram[RAM_WORDS];
	const uint32_t at = RAM_BASE + 0x40;
	uint32_t *frame = &ram[(at - RAM_BASE) / 4];
	const struct crash_esf esf = {
		.pc = 0x1a2b4u,
		.lr = 0x1a2a1u,
		/* Zephyr's copy: its IPSR bits cleared for a return to the thread. */
		.xpsr = 0x61000000u,
		.exc_return = EXC_RETURN_THREAD,
	};
	struct crash_input input;

	memset(ram, 0, sizeof(ram));
	/* r0, r1, r2, r3, r12, lr, pc, and the xPSR as stacked: the exception's number in it. */
	frame[5] = 0x1a2a1u;
	frame[6] = 0x1a2b4u;
	frame[7] = 0x61000006u;
	input = an_input(NULL, 0);
	input.sp = 0;
	crash_input_frame(&input, &esf, at, frame, RAM_END);
	CHECK(input.pc == 0x1a2b4u);
	CHECK(input.lr == 0x1a2a1u);
	CHECK(input.psr == 0x61000006u);
	CHECK(input.sp == at + 32);
	CHECK(input.stack == frame + 8);
	CHECK(input.stack_words == (RAM_END - (at + 32)) / 4);

	/* A word added to align the stack (xPSR bit 9). */
	frame[7] = 0x61000206u;
	crash_input_frame(&input, &esf, at, frame, RAM_END);
	CHECK(input.sp == at + 36);
	CHECK(input.stack == frame + 9);

	/* The FP registers after the frame, and both. */
	const struct crash_esf fp = {
		.pc = esf.pc,
		.lr = esf.lr,
		.xpsr = esf.xpsr,
		.exc_return = EXC_RETURN_THREAD_FP,
	};

	frame[7] = 0x61000006u;
	crash_input_frame(&input, &fp, at, frame, RAM_END);
	CHECK(input.sp == at + 32 + 0x48);
	CHECK(input.stack == frame + 8 + 18);
	frame[7] = 0x61000206u;
	crash_input_frame(&input, &fp, at, frame, RAM_END);
	CHECK(input.sp == at + 32 + 0x48 + 4);
	CHECK(input.stack_words == (RAM_END - (at + 32 + 0x48 + 4)) / 4);

	/* A stack pointer before the exception at the very end of the RAM: nothing of it to read. */
	const uint32_t last = RAM_END - 32;
	uint32_t *top = &ram[(last - RAM_BASE) / 4];

	top[5] = esf.lr;
	top[6] = esf.pc;
	top[7] = 0x61000006u;
	input = an_input(NULL, 0);
	crash_input_frame(&input, &esf, last, top, RAM_END);
	CHECK(input.sp == RAM_END);
	CHECK(input.stack == NULL);
	CHECK(input.stack_words == 0);
}

static void test_a_frame_that_is_not_the_copy_is_not_read(void)
{
	static uint32_t ram[RAM_WORDS];
	const uint32_t at = RAM_BASE + 0x40;
	uint32_t *frame = &ram[(at - RAM_BASE) / 4];
	const struct crash_esf esf = {
		.pc = 0x1a2b4u,
		.lr = 0x1a2a1u,
		.xpsr = 0x61000000u,
		.exc_return = EXC_RETURN_THREAD,
	};
	struct crash_input input;

	memset(ram, 0, sizeof(ram));
	frame[5] = 0x1a2a1u;
	frame[6] = 0x1a2b5u; /* another pc */
	frame[7] = 0x61000006u;
	input = an_input(NULL, 0);
	input.sp = 0;
	crash_input_frame(&input, &esf, at, frame, RAM_END);
	/* The registers of Zephyr's copy, its xPSR as it is, and no stack. */
	CHECK(input.pc == 0x1a2b4u);
	CHECK(input.lr == 0x1a2a1u);
	CHECK(input.psr == 0x61000000u);
	CHECK(input.sp == 0);
	CHECK(input.stack == NULL);

	frame[6] = 0x1a2b4u;
	frame[5] = 0x1a2a3u; /* another lr */
	crash_input_frame(&input, &esf, at, frame, RAM_END);
	CHECK(input.sp == 0);
	CHECK(input.stack == NULL);

	/* No frame found at all. */
	crash_input_frame(&input, &esf, 0, NULL, RAM_END);
	CHECK(input.pc == 0x1a2b4u);
	CHECK(input.sp == 0);
	CHECK(input.stack == NULL);
}

int main(void)
{
	test_the_layout_is_the_same_in_every_image();
	test_a_record_is_filled_in();
	test_the_fault_address_is_the_one_cfsr_names();
	test_what_tfm_kept_of_a_fault();
	test_an_unsent_record_is_kept();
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
	test_an_assert_is_where_it_failed();
	test_a_crash_before_the_diary_gets_its_boot_later();
	test_the_frame_is_on_the_stack_exc_return_names();
	test_the_stack_pointer_before_the_exception();
	test_a_frame_that_is_not_the_copy_is_not_read();

	printf("crash_record_tests: %d checks, %d failures\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
