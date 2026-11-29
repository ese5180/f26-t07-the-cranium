/*
 * The board simulator's protocol: one JSON object per line in, JSON lines out. docs/board-simulator.md
 * has the design; this is the reference for the commands.
 *
 * Every command gets the events it caused, then exactly one reply:
 *   {"re":"<cmd>","ok":true,...}   or   {"re":"<cmd>","ok":false,"error":{"class":...,"message":...}}
 * Error classes: protocol (not a JSON object, no or unknown cmd), argument (a field is missing or
 * wrong), state (not now: the board is off), cloud (the simulated console refused), unsupported (not
 * simulated), internal.
 *
 * Commands:
 *   info                                     the simulator and its board
 *   power_on  [fresh] [version] [provisioned] [board] [layout]
 *             fresh (the default the first time): a new board, flashed with version (1.19.3+0) over
 *             the debug port and, unless provisioned is false, provisioned. Then the power comes on.
 *   power_off                                the power goes, with no warning
 *   power_cut [during:"swap"] [after_sectors]
 *             with no during: as power_off. during swap: the next swap loses power after that many
 *             sectors (default 10), and the board stays off until power_on.
 *   reset                                    the reset button
 *   run       seconds | ms                   simulated time goes by (at most a day per command)
 *   button    n:1-4 action:press|release|click|hold [ms]   click is 100 ms, hold 6 s unless ms says
 *   console   line                           a line on the serial console
 *   wifi      up:true|false                  the access point in range or not
 *   watch     leds:true|false                LED changes as events
 *   state                                    the board: power, version, update, LEDs, network, flash
 *   cloud     op:release|deploy|revoke|promote_golden|cancel|jobs|releases|shadow|rules ...
 *             see sim_cloud.c
 *   pi        op:transfer hex | state | card present | load_card path
 *             | os_file path version sha256 [from] [job] [offer]
 *             a stand-in Raspberry Pi on the board's SPI link, in a simulator built with it (make sim
 *             SIM_SRC=<a firmware with src/pi>): one transfer of 512 bytes, what the Pi clocks out in
 *             hex, and what the board clocked out; the link's state; the SD card out or in; a card
 *             written from a computer in its place; a Pi OS update's file brought onto the card and
 *             offered (sim_pi.c). Unsupported otherwise.
 *   own       op:crash pc | ack_lost lost | record
 *             on a firmware with our own diagnostics (src/own/, sim_own.c): a usage fault at pc through
 *             the firmware's own fatal error hook, the shadow's acknowledgement lost or not, the crash
 *             record as it is. Not a command otherwise.
 *   bluetooth op:connect|pair|read_list|disconnect|state [passkey]
 *             a phone, in the window that holding Button 1 opens (sim_bt.c): it connects, pairs with
 *             a passkey of 6 digits, reads the image list, goes. The reply has the Bluetooth state.
 *   quit
 *
 * Events: {"ev":..., "t": <simulated ms>, ...}: ready, serial (a line of the UART), log (a line of the
 * firmware's log), boot, bootloader, power, led, cloud, bluetooth (what: open, connected, paired,
 * pairing_failed, disconnected, closed).
 */

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sim.h"
#include "sim_board.h"
#if defined(SIM_OWN)
#include "sim_own.h"
#endif
#include "sim_bt.h"
#include "sim_pi.h"

#define PROTOCOL_VERSION 1
#define DAY_MS           (24LL * 3600 * 1000)

static int64_t world_ms;
static bool quit;
static bool set_up;

/* Everything that goes out, line after line, until the caller takes it. */
static char *out;
static size_t out_used;
static size_t out_size;

static char serial_line[1024];
static size_t serial_used;

int64_t sim_now_ms(void)
{
	return world_ms;
}

static void put_line(const char *line)
{
	size_t length = strlen(line);

	if (out_used + length + 2 > out_size) {
		size_t size = out_size == 0 ? 65536 : out_size;
		char *bigger;

		while (out_used + length + 2 > size) {
			size *= 2;
		}
		bigger = realloc(out, size);
		if (bigger == NULL) {
			abort();
		}
		out = bigger;
		out_size = size;
	}
	memcpy(out + out_used, line, length);
	out_used += length;
	out[out_used++] = '\n';
	out[out_used] = '\0';
}

static void put_object(cJSON *object)
{
	char *text = cJSON_PrintUnformatted(object);

	if (text != NULL) {
		put_line(text);
		free(text);
	}
	cJSON_Delete(object);
}

void sim_emit(const char *ev, cJSON *fields)
{
	cJSON *line = cJSON_CreateObject();

	cJSON_AddStringToObject(line, "ev", ev);
	cJSON_AddNumberToObject(line, "t", (double)world_ms);
	if (fields != NULL) {
		cJSON *item;

		while ((item = fields->child) != NULL) {
			cJSON_DetachItemViaPointer(fields, item);
			cJSON_AddItemToObject(line, item->string, item);
		}
		cJSON_Delete(fields);
	}
	put_object(line);
}

static void serial_flush(void)
{
	cJSON *fields = cJSON_CreateObject();

	serial_line[serial_used] = '\0';
	cJSON_AddStringToObject(fields, "text", serial_line);
	sim_emit("serial", fields);
	serial_used = 0;
}

void sim_serial(const char *text, size_t length)
{
	for (size_t i = 0; i < length; i++) {
		if (text[i] == '\r') {
			continue;
		}
		if (text[i] == '\n') {
			serial_flush();
			continue;
		}
		if (serial_used == sizeof(serial_line) - 1) {
			serial_flush();
		}
		serial_line[serial_used++] = text[i];
	}
}

/* ---- replies ---------------------------------------------------------------------------------- */

static void reply_ok(const char *cmd, cJSON *fields)
{
	cJSON *line = cJSON_CreateObject();

	cJSON_AddStringToObject(line, "re", cmd);
	cJSON_AddBoolToObject(line, "ok", true);
	if (fields != NULL) {
		cJSON *item;

		while ((item = fields->child) != NULL) {
			cJSON_DetachItemViaPointer(fields, item);
			cJSON_AddItemToObject(line, item->string, item);
		}
		cJSON_Delete(fields);
	}
	put_object(line);
}

static void reply_error(const char *cmd, const char *error_class, const char *message)
{
	cJSON *line = cJSON_CreateObject();
	cJSON *error;

	if (cmd != NULL) {
		cJSON_AddStringToObject(line, "re", cmd);
	} else {
		cJSON_AddNullToObject(line, "re");
	}
	cJSON_AddBoolToObject(line, "ok", false);
	error = cJSON_AddObjectToObject(line, "error");
	cJSON_AddStringToObject(error, "class", error_class);
	cJSON_AddStringToObject(error, "message", message);
	put_object(line);
}

/* ---- the commands --------------------------------------------------------------------------------- */

static void run_ms(int64_t ms)
{
	int step = sim_board_step_ms();

	for (int64_t done = 0; done < ms && !quit; done += step) {
		world_ms += step;
		sim_board_step();
	}
}

static bool number_field(const cJSON *command, const char *name, double low, double high,
			 double *value)
{
	const cJSON *item = cJSON_GetObjectItem(command, name);

	if (!cJSON_IsNumber(item) || item->valuedouble < low || item->valuedouble > high) {
		return false;
	}
	*value = item->valuedouble;
	return true;
}

static int power_on(const cJSON *command, char *error, size_t len)
{
	const cJSON *fresh = cJSON_GetObjectItem(command, "fresh");
	const cJSON *provisioned = cJSON_GetObjectItem(command, "provisioned");
	const char *version = cJSON_GetStringValue(cJSON_GetObjectItem(command, "version"));
	const char *board = cJSON_GetStringValue(cJSON_GetObjectItem(command, "board"));
	const cJSON *layout = cJSON_GetObjectItem(command, "layout");

	if (!set_up || cJSON_IsTrue(fresh)) {
		static uint8_t image[SIM_SLOT_SIZE];
		struct sim_image_spec spec = { .layout = 1, .body_size = 200 * 1024 };
		uint8_t hash[SIM_SHA256_SIZE];
		size_t length;

		if (fw_version_parse(version != NULL ? version : "1.19.3+0", &spec.version) != 0) {
			(void)snprintf(error, len, "\"version\" must be a version such as 1.19.3+0");
			return -EINVAL;
		}
		(void)snprintf(spec.board, sizeof(spec.board), "%s", board != NULL ? board : "nrf7002dk");
		if (cJSON_IsNumber(layout)) {
			spec.layout = (uint32_t)layout->valuedouble;
		}
		length = sim_image_build(&spec, image, sizeof(image), hash);
		if (length == 0) {
			(void)snprintf(error, len, "\"board\" must be 1 to 16 characters");
			return -EINVAL;
		}

		sim_board_power(false);
		sim_board_reset();
		sim_hal_reset();
		(void)sim_hal_flash_primary(image, length);
		if (!cJSON_IsFalse(provisioned) && sim_board_provision("simboard1") != 0) {
			(void)snprintf(error, len, "provisioning failed");
			return -EIO;
		}
		set_up = true;
	} else if (sim_board_powered()) {
		(void)snprintf(error, len, "the board is on already");
		return -EALREADY;
	}

	sim_board_power(true);
	return 0;
}

static void handle(const cJSON *command)
{
	const char *cmd = cJSON_GetStringValue(cJSON_GetObjectItem(command, "cmd"));
	char error[160] = "";
	double value;

	if (cmd == NULL) {
		reply_error(NULL, "protocol", "\"cmd\" is missing");
		return;
	}

	if (strcmp(cmd, "info") == 0) {
		cJSON *fields = cJSON_CreateObject();

		cJSON_AddNumberToObject(fields, "protocol", PROTOCOL_VERSION);
		cJSON_AddStringToObject(fields, "board", "nrf7002dk");
		cJSON_AddNumberToObject(fields, "step_ms", sim_board_step_ms());
		if (sim_pi_level() != NULL) {
			cJSON_AddStringToObject(fields, "pi", sim_pi_level());
		} else {
			cJSON_AddNullToObject(fields, "pi");
		}
		reply_ok(cmd, fields);
	} else if (strcmp(cmd, "power_on") == 0) {
		int err = power_on(command, error, sizeof(error));

		if (err != 0) {
			reply_error(cmd, err == -EALREADY ? "state" : "argument", error);
		} else {
			reply_ok(cmd, NULL);
		}
	} else if (strcmp(cmd, "power_off") == 0) {
		sim_board_power(false);
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "power_cut") == 0) {
		const char *during = cJSON_GetStringValue(cJSON_GetObjectItem(command, "during"));

		if (during == NULL) {
			sim_board_power(false);
			reply_ok(cmd, NULL);
		} else if (strcmp(during, "swap") == 0) {
			double sectors = 10;

			if (cJSON_GetObjectItem(command, "after_sectors") != NULL &&
			    !number_field(command, "after_sectors", 0, SIM_SLOT_SIZE / SIM_SECTOR_SIZE,
					  &sectors)) {
				reply_error(cmd, "argument", "\"after_sectors\" must be 0 to 228");
				return;
			}
			sim_hal_arm_swap_cut((int)sectors);
			reply_ok(cmd, NULL);
		} else {
			reply_error(cmd, "unsupported", "a power cut can be armed for \"swap\" only");
		}
	} else if (strcmp(cmd, "reset") == 0) {
		if (!sim_board_powered()) {
			reply_error(cmd, "state", "the board is off");
			return;
		}
		sim_board_reset_pin();
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "run") == 0) {
		int64_t ms;

		if (number_field(command, "seconds", 0, DAY_MS / 1000, &value)) {
			ms = (int64_t)(value * 1000);
		} else if (number_field(command, "ms", 0, (double)DAY_MS, &value)) {
			ms = (int64_t)value;
		} else {
			reply_error(cmd, "argument", "\"seconds\" or \"ms\": 0 to a day");
			return;
		}
		run_ms(ms);
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "button") == 0) {
		const char *action = cJSON_GetStringValue(cJSON_GetObjectItem(command, "action"));
		double hold = 6000;
		int n;
		int err = 0;

		if (!number_field(command, "n", 1, 4, &value)) {
			reply_error(cmd, "argument", "\"n\" must be 1 to 4");
			return;
		}
		n = (int)value;
		if (action == NULL) {
			action = "click";
		}
		if (cJSON_GetObjectItem(command, "ms") != NULL &&
		    !number_field(command, "ms", 0, 60000, &hold)) {
			reply_error(cmd, "argument", "\"ms\" must be 0 to 60000");
			return;
		}
		if (!sim_board_powered()) {
			reply_error(cmd, "state", "the board is off");
			return;
		}
		if (strcmp(action, "press") == 0) {
			err = sim_board_button(n, true);
		} else if (strcmp(action, "release") == 0) {
			err = sim_board_button(n, false);
		} else if (strcmp(action, "click") == 0 || strcmp(action, "hold") == 0) {
			err = sim_board_button(n, true);
			if (err == 0) {
				run_ms(strcmp(action, "click") == 0 ? 100 : (int64_t)hold);
				err = sim_board_button(n, false);
			}
		} else {
			reply_error(cmd, "argument", "\"action\" is press, release, click or hold");
			return;
		}
		if (err == -EALREADY) {
			reply_error(cmd, "state", "the button is already so");
			return;
		}
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "console") == 0) {
		const char *line = cJSON_GetStringValue(cJSON_GetObjectItem(command, "line"));

		if (line == NULL || strpbrk(line, "\r\n") != NULL) {
			reply_error(cmd, "argument", "\"line\" is one line of text");
			return;
		}
		if (sim_board_console(line) != 0) {
			reply_error(cmd, "state", "the application does not run");
			return;
		}
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "wifi") == 0) {
		const cJSON *up = cJSON_GetObjectItem(command, "up");

		if (!cJSON_IsBool(up)) {
			reply_error(cmd, "argument", "\"up\" is true or false");
			return;
		}
		sim_board_network(cJSON_IsTrue(up));
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "watch") == 0) {
		const cJSON *leds = cJSON_GetObjectItem(command, "leds");

		if (!cJSON_IsBool(leds)) {
			reply_error(cmd, "argument", "\"leds\" is true or false");
			return;
		}
		sim_board_watch_leds(cJSON_IsTrue(leds));
		reply_ok(cmd, NULL);
#if defined(SIM_OWN)
	} else if (strcmp(cmd, "own") == 0) {
		/* Our own diagnostics (#365): {"op":"crash","pc":N}, {"op":"ack_lost","lost":bool}, {"op":"record"}. */
		const char *op = cJSON_GetStringValue(cJSON_GetObjectItem(command, "op"));
		cJSON *fields = cJSON_CreateObject();

		if (op != NULL && strcmp(op, "crash") == 0) {
			double pc;

			if (!number_field(command, "pc", 0, UINT32_MAX, &pc)) {
				cJSON_Delete(fields);
				reply_error(cmd, "argument", "\"pc\" is an address, 0 to 0xffffffff");
				return;
			}
			if (sim_board_crash((uint32_t)pc) != 0) {
				cJSON_Delete(fields);
				reply_error(cmd, "state", "the application does not run");
				return;
			}
		} else if (op != NULL && strcmp(op, "ack_lost") == 0) {
			sim_own_ack_lost(cJSON_IsTrue(cJSON_GetObjectItem(command, "lost")));
		} else if (op != NULL && strcmp(op, "record") == 0) {
			bool valid;
			bool sent;
			unsigned int lost;
			uint32_t pc;
			int strays;

			sim_own_crash_peek(&valid, &sent, &lost, &pc, &strays);
			cJSON_AddBoolToObject(fields, "valid", valid);
			cJSON_AddBoolToObject(fields, "sent", sent);
			cJSON_AddNumberToObject(fields, "lost", lost);
			cJSON_AddNumberToObject(fields, "pc", pc);
			cJSON_AddNumberToObject(fields, "stray_reads", strays);
		} else {
			cJSON_Delete(fields);
			reply_error(cmd, "argument", "\"op\" is crash, ack_lost or record");
			return;
		}
		reply_ok(cmd, fields);
#endif
	} else if (strcmp(cmd, "state") == 0) {
		cJSON *fields = cJSON_CreateObject();

		cJSON_AddItemToObject(fields, "board", sim_board_state());
		reply_ok(cmd, fields);
	} else if (strcmp(cmd, "cloud") == 0) {
		const char *error_class = "argument";
		cJSON *fields = sim_cloud_command(command, &error_class, error, sizeof(error));

		if (fields == NULL) {
			reply_error(cmd, error_class, error);
		} else {
			reply_ok(cmd, fields);
		}
	} else if (strcmp(cmd, "bluetooth") == 0) {
		const char *error_class = "argument";
		cJSON *fields;

		if (!sim_board_running()) {
			reply_error(cmd, "state", "the application does not run");
			return;
		}
		fields = sim_board_bluetooth(command, &error_class, error, sizeof(error));
		if (fields == NULL) {
			reply_error(cmd, error_class, error);
		} else {
			reply_ok(cmd, fields);
		}
	} else if (strcmp(cmd, "quit") == 0) {
		quit = true;
		reply_ok(cmd, NULL);
	} else if (strcmp(cmd, "pi") == 0) {
		const char *error_class = "argument";
		cJSON *fields;

		if (sim_pi_level() == NULL) {
			(void)sim_pi_command(command, &error_class, error, sizeof(error));
			reply_error(cmd, error_class, error);
			return;
		}
		if (!sim_board_running()) {
			reply_error(cmd, "state", "the application does not run");
			return;
		}
		fields = sim_board_pi(command, &error_class, error, sizeof(error));
		if (fields == NULL) {
			reply_error(cmd, error_class, error);
		} else {
			reply_ok(cmd, fields);
		}
	} else if (strcmp(cmd, "sd") == 0) {
		reply_error(cmd, "unsupported", "not simulated yet: docs/board-simulator.md");
	} else {
		(void)snprintf(error, sizeof(error), "no command \"%.40s\"", cmd);
		reply_error(cmd, "protocol", error);
	}
}

/* ---- the entry points ----------------------------------------------------------------------------- */

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#define EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define EXPORT
#endif

/* Starts the simulator; its output is the ready event. */
EXPORT const char *board_sim_start(void)
{
	out_used = 0;
	world_ms = 0;
	quit = false;
	set_up = false;
	sim_cloud_reset();
	sim_hal_reset();
	sim_board_reset();
	{
		cJSON *fields = cJSON_CreateObject();

		cJSON_AddNumberToObject(fields, "protocol", PROTOCOL_VERSION);
		sim_emit("ready", fields);
	}
	return out;
}

/* One line in; what came of it out, as JSON lines. Valid until the next call. */
EXPORT const char *board_sim_command(const char *line)
{
	cJSON *command;

	out_used = 0;
	if (out != NULL) {
		out[0] = '\0';
	}
	command = cJSON_Parse(line);
	if (!cJSON_IsObject(command)) {
		reply_error(NULL, "protocol", "a line must be one JSON object");
	} else {
		handle(command);
	}
	cJSON_Delete(command);
	return out != NULL ? out : "";
}

EXPORT int board_sim_quit(void)
{
	return quit;
}

#if !defined(__EMSCRIPTEN__)
int main(void)
{
	static char line[1 << 16];

	fputs(board_sim_start(), stdout);
	fflush(stdout);
	while (!quit && fgets(line, sizeof(line), stdin) != NULL) {
		size_t length = strlen(line);

		while (length > 0 && (line[length - 1] == '\n' || line[length - 1] == '\r')) {
			line[--length] = '\0';
		}
		if (length == 0) {
			continue;
		}
		fputs(board_sim_command(line), stdout);
		fflush(stdout);
	}
	return 0;
}
#endif
