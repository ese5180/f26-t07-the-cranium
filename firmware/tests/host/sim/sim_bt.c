/*
 * The simulated board's Bluetooth, as the nRF7002 DK ships it: updates over Bluetooth
 * (CONFIG_APP_BT_OTA), offline mode (CONFIG_APP_BT_OFFLINE) and with it the board's own passkey
 * (CONFIG_APP_BT_STATIC_PASSKEY). What the rest of the firmware calls of src/bt/bt_ota.h and
 * bt_offline.h is here, with the same decisions and the same console lines:
 *
 * - the real src/bt/bt_passkey.c, included as sim_board.c includes its modules, on a simulated TF-M
 *   protected storage that a restart and a power cut keep, and that only a new board loses;
 * - the window that holding Button 1 opens, decided and timed by the real policy
 *   (bt_ota_may_open(), bt_ota_window_open/tick/press() in src/policy/bt_ota_policy.c);
 * - a phone on the protocol's bluetooth command, which connects, pairs with a passkey and goes;
 * - BT_OFFLINE|NEW's passkey, drawn as src/bt/bt_offline.c draws it, from the simulator's own
 *   random numbers.
 *
 * No radio, GATT or MCUmgr: an image is never sent over Bluetooth here, so a window never has one
 * to offer, and no image is ever on trial by Bluetooth. docs/board-simulator.md, "Bluetooth".
 */

#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/sys/atomic.h>

#include "sim.h"
#include "sim_bt.h"

/* ---- the firmware's log, to the protocol, as in sim_board.c ------------------------------------- */

#undef LOG_ERR
#undef LOG_WRN
#undef LOG_INF
#undef LOG_DBG
#define LOG_ERR(...) sim_log("bt_passkey", "err", __VA_ARGS__)
#define LOG_WRN(...) sim_log("bt_passkey", "wrn", __VA_ARGS__)
#define LOG_INF(...) sim_log("bt_passkey", "inf", __VA_ARGS__)
#define LOG_DBG(...) do { } while (0)

/* ---- TF-M's protected storage: one record, which only a new board loses ------------------------- */

#include <psa/protected_storage.h>

static struct {
	bool present;
	psa_storage_uid_t uid;
	size_t length;
	uint8_t data[64];
} storage;

psa_status_t psa_ps_set(psa_storage_uid_t uid, size_t data_length, const void *p_data,
			psa_storage_create_flags_t create_flags)
{
	(void)create_flags;
	if (data_length > sizeof(storage.data) || (storage.present && storage.uid != uid)) {
		return PSA_ERROR_STORAGE_FAILURE;
	}
	storage.present = true;
	storage.uid = uid;
	storage.length = data_length;
	memcpy(storage.data, p_data, data_length);
	return PSA_SUCCESS;
}

psa_status_t psa_ps_get(psa_storage_uid_t uid, size_t data_offset, size_t data_size, void *p_data,
			size_t *p_data_length)
{
	size_t length;

	if (!storage.present || storage.uid != uid) {
		return PSA_ERROR_DOES_NOT_EXIST;
	}
	if (data_offset > storage.length) {
		return PSA_ERROR_GENERIC_ERROR;
	}
	length = storage.length - data_offset;
	if (length > data_size) {
		length = data_size;
	}
	memcpy(p_data, storage.data + data_offset, length);
	*p_data_length = length;
	return PSA_SUCCESS;
}

psa_status_t psa_ps_remove(psa_storage_uid_t uid)
{
	if (!storage.present || storage.uid != uid) {
		return PSA_ERROR_DOES_NOT_EXIST;
	}
	memset(&storage, 0, sizeof(storage));
	return PSA_SUCCESS;
}

/* ---- the real bt_passkey.c ------------------------------------------------------------------------- */

#include "bt_passkey.c"

#include "app_events.h"
#include "bt_offline.h"
#include "bt_offline_policy.h"
#include "bt_ota.h"
#include "cloud.h"
#include "device.h"
#include "identity.h"
#include "net.h"
#include "ota.h"

#include <zephyr/dfu/mcuboot.h>

/* Zephyr's values, which the board's console lines print. */
#define SIM_BT_SECURITY_ERR_AUTH_FAIL       1
#define SIM_BT_HCI_ERR_REMOTE_USER_TERM     0x13
#define SIM_BT_HCI_ERR_LOCALHOST_TERM       0x16

/* ---- the window and the phone ------------------------------------------------------------------- */

static struct {
	struct bt_ota_window window;
	/* The phone's link, as bt_ota.c's atomics have it. */
	bool connected;
	bool secure;
	uint32_t failed_pairings;
	uint32_t list_reads;
	/* The passkey of the pairing under way, and whether it is the board's own. */
	bool pairing;
	bool own_passkey;
	uint32_t passkey;
	bool advertising;
} bt;

/* The simulator's random numbers: the same run gives the same passkeys. A new board starts them again. */
static uint32_t random_state = 0x2545f491U;

static uint32_t next_random(void)
{
	/* xorshift32 */
	random_state ^= random_state << 13;
	random_state ^= random_state >> 17;
	random_state ^= random_state << 5;
	return random_state;
}

static void emit_bt(const char *what)
{
	cJSON *fields = cJSON_CreateObject();

	cJSON_AddStringToObject(fields, "what", what);
	sim_emit("bluetooth", fields);
}

static bool provisioned(void)
{
	return identity_settings_get() != NULL && net_has_credentials();
}

static void phone_gone(uint8_t reason, const char *text)
{
	if (!bt.connected) {
		return;
	}
	bt.connected = false;
	bt.secure = false;
	bt.pairing = false;
	bt.list_reads = 0;
	console_event("BT", "the phone is gone: reason 0x%02x%s", (unsigned int)reason, text);
	emit_bt("disconnected");
}

static void close_window(void)
{
	bt.advertising = false;
	bt_passkey_window_close();
	console_event("BT", "closed: %s", bt_ota_closed_text(bt.window.closed));
	phone_gone(SIM_BT_HCI_ERR_LOCALHOST_TERM, " (this board closed the link)");
	emit_bt("closed");
	ota_bt_leave();
}

static void apply(uint32_t actions)
{
	if (actions & BT_OTA_DO_ADVERTISE) {
		bt.advertising = true;
	}
	if (actions & BT_OTA_DO_DISCONNECT) {
		phone_gone(SIM_BT_HCI_ERR_LOCALHOST_TERM, " (this board closed the link)");
	}
	/* BT_OTA_DO_OFFER, _INSTALL and _TRY_PROOF need an image sent over Bluetooth: never here. */
	if (actions & BT_OTA_DO_CLOSE) {
		close_window();
	}
}

static void open_window(bool proof_only)
{
	memset(&bt, 0, sizeof(bt));
	bt_ota_window_open(&bt.window, proof_only, CONFIG_APP_BT_OTA_WINDOW_SECONDS);
	bt_passkey_window_open();
	if (!proof_only) {
		ota_bt_enter();
	}
	bt.advertising = true;
	console_event("BT", "open for %d s%s", CONFIG_APP_BT_OTA_WINDOW_SECONDS,
		      proof_only ? ", to prove the image on trial" : "");
	emit_bt("open");
}

/* ---- bt_ota.h ------------------------------------------------------------------------------------ */

void bt_ota_on_boot(bool on_trial, bool has_trailer, bool job_record)
{
	/* No update ever came over Bluetooth, so there is no record of one to finish. */
	(void)on_trial;
	(void)has_trailer;
	(void)job_record;
}

bool bt_ota_on_button(uint8_t button, bool long_press, bool physical)
{
	struct bt_ota_board board;
	enum bt_ota_open open;

	/* A command on the console is not a person. It stays out of this altogether. */
	if (!physical) {
		return false;
	}

	if (bt.window.phase != BT_OTA_CLOSED) {
		apply(bt_ota_window_press(&bt.window, button));
		return true;
	}

	if (button != APP_BUTTON_1 || !long_press || ota_state() == OTA_AWAITING_USER) {
		return false;
	}

	board = (struct bt_ota_board){
		.factory = device_is_factory(),
		.provisioned = provisioned(),
		.idle = ota_state() == OTA_IDLE,
		.testing = ota_state() == OTA_TESTING,
		.job_record = ota_bt_has_job(),
		.swap_pending = mcuboot_swap_type_multi(0) != BOOT_SWAP_TYPE_NONE,
		.link_up = bt.connected,
	};
	open = bt_ota_may_open(&board);

	switch (open) {
	case BT_OTA_OPEN_UPLOAD:
		open_window(false);
		return true;
	case BT_OTA_OPEN_PROOF:
		open_window(true);
		return true;
	default:
		console_event("BT", "not opening: %s", bt_ota_open_text(open));
		return true;
	}
}

void bt_ota_on_tick(void)
{
	struct bt_ota_link link;

	/* A count of failures that has changed goes into storage, and the passkey may be locked by it. */
	(void)bt_passkey_persist();

	if (bt.window.phase == BT_OTA_CLOSED) {
		return;
	}

	link = (struct bt_ota_link){
		.connected = bt.connected,
		.secure = bt.secure,
		.failed_pairings = bt.failed_pairings,
		.list_reads = bt.list_reads,
	};
	apply(bt_ota_window_tick(&bt.window, &link));
}

void bt_ota_on_cloud_proof(void)
{
}

void bt_ota_on_cloud_up(void)
{
}

int bt_ota_upload_view(struct fw_version *version)
{
	(void)version;
	return -ENOENT;
}

bool bt_ota_accept_offer(void)
{
	return false;
}

bool bt_ota_is_open(void)
{
	return bt.window.phase != BT_OTA_CLOSED;
}

enum ui_state bt_ota_ui_state(void)
{
	switch (bt.window.phase) {
	case BT_OTA_READY:
		return UI_UPDATE_OFFERED;
	case BT_OTA_LINKED:
		return UI_UPDATE_IN_PROGRESS;
	default:
		return UI_BT_WINDOW;
	}
}

/* ---- bt_offline.h ------------------------------------------------------------------------------- */

void bt_offline_on_tick(void)
{
}

int bt_offline_new_passkey(uint32_t *passkey, uint16_t *tag)
{
	uint32_t words[8];
	int err = -EIO;

	if (bt_ota_is_open()) {
		return -EBUSY;
	}

	for (int attempt = 0; attempt < 4 && err != 0; attempt++) {
		for (size_t i = 0; i < ARRAY_SIZE(words); i++) {
			words[i] = next_random();
		}
		err = bt_offline_passkey_from_random(words, ARRAY_SIZE(words), passkey, tag) ? 0 : -EAGAIN;
	}

	memset(words, 0, sizeof(words));
	if (err != 0) {
		return err;
	}

	return bt_passkey_store(*passkey, *tag);
}

/* ---- the simulator's side (sim_bt.h) -------------------------------------------------------------- */

void sim_bt_reset(void)
{
	memset(&storage, 0, sizeof(storage));
	random_state = 0x2545f491U;
}

void sim_bt_clear_ram(void)
{
	memset(&bt, 0, sizeof(bt));
	memset(&kept, 0, sizeof(kept));
	have_record = false;
	failures_written = 0;
	(void)atomic_set(&state, BT_PASSKEY_STATE_NONE);
	(void)atomic_set(&window_passkey, 0);
	(void)atomic_set(&failures, 0);
}

void sim_bt_boot(void)
{
	/* main.c: before anything can open a window or ask for STATUS. */
	bt_passkey_init();
}

static const char *phase_name(enum bt_ota_phase phase)
{
	switch (phase) {
	case BT_OTA_OPEN:
		return "open";
	case BT_OTA_LINKED:
		return "linked";
	case BT_OTA_READY:
		return "ready";
	default:
		return "closed";
	}
}

cJSON *sim_bt_state(bool running)
{
	cJSON *state = cJSON_CreateObject();

	cJSON_AddBoolToObject(state, "stored", storage.present);
	if (!running) {
		return state;
	}
	cJSON_AddStringToObject(state, "window", phase_name(bt.window.phase));
	cJSON_AddBoolToObject(state, "advertising", bt.window.phase != BT_OTA_CLOSED && bt.advertising);
	cJSON_AddBoolToObject(state, "connected", bt.connected);
	cJSON_AddBoolToObject(state, "paired", bt.secure);
	cJSON_AddStringToObject(state, "passkey", bt_passkey_state_name(bt_passkey_state()));
	cJSON_AddNumberToObject(state, "failures", bt_passkey_failures());
	return state;
}

/* The pairing that the board asks for as soon as a phone connects: bt_ota.c's on_app_passkey() and
 * on_passkey_display(). The board's own passkey is never shown; one the host draws is.
 */
static void start_pairing(void)
{
	uint32_t own = bt_passkey_for_pairing(bt.failed_pairings);

	bt.pairing = true;
	bt.own_passkey = own != BT_PASSKEY_NONE;
	if (bt.own_passkey) {
		bt.passkey = own;
		console_event("BT", "pairing with the board's own passkey: it is never shown here");
	} else {
		bt.passkey = next_random() % 1000000U;
		console_event("BT", "passkey %06u", (unsigned int)bt.passkey);
	}
}

/* What a phone lets a person type: any 6 digits, also the ones that the board refuses to store. */
static bool six_digits(const char *text, uint32_t *value)
{
	*value = 0;
	if (text == NULL || strlen(text) != 6) {
		return false;
	}
	for (int i = 0; i < 6; i++) {
		if (text[i] < '0' || text[i] > '9') {
			return false;
		}
		*value = *value * 10U + (uint32_t)(text[i] - '0');
	}
	return true;
}

cJSON *sim_bt_command(const cJSON *command, const char **error_class, char *error, size_t error_len)
{
	const char *op = cJSON_GetStringValue(cJSON_GetObjectItem(command, "op"));
	cJSON *fields;

	*error_class = "argument";
	if (op == NULL) {
		(void)snprintf(error, error_len, "\"op\" is connect, pair, read_list, disconnect or state");
		return NULL;
	}

	if (strcmp(op, "state") == 0) {
		/* Below. */
	} else if (strcmp(op, "connect") == 0) {
		if (bt.window.phase == BT_OTA_CLOSED || !bt.advertising) {
			*error_class = "state";
			(void)snprintf(error, error_len, "the board does not advertise: hold Button 1");
			return NULL;
		}
		if (bt.connected) {
			*error_class = "state";
			(void)snprintf(error, error_len, "a phone is connected already");
			return NULL;
		}
		bt.connected = true;
		bt.secure = false;
		console_event("BT", "a phone connected");
		emit_bt("connected");
		start_pairing();
	} else if (strcmp(op, "pair") == 0) {
		const char *text = cJSON_GetStringValue(cJSON_GetObjectItem(command, "passkey"));
		uint32_t entered;

		if (!six_digits(text, &entered)) {
			(void)snprintf(error, error_len, "\"passkey\" is 6 digits");
			return NULL;
		}
		if (!bt.connected || bt.secure) {
			*error_class = "state";
			(void)snprintf(error, error_len, bt.secure ? "paired already" : "no phone is connected");
			return NULL;
		}
		if (!bt.pairing) {
			start_pairing();
		}
		bt.pairing = false;
		if (entered == bt.passkey) {
			bt.secure = true;
			console_event("BT", "paired: LE Secure Connections, authenticated");
			emit_bt("paired");
		} else {
			/* A wrong passkey: the one failure that gives bits of a passkey away. Counted at once. */
			if (bt.own_passkey) {
				bt_passkey_count_failure();
			}
			bt.failed_pairings++;
			console_event("BT", "pairing failed: %d", SIM_BT_SECURITY_ERR_AUTH_FAIL);
			emit_bt("pairing_failed");
		}
		bt.passkey = 0;
	} else if (strcmp(op, "read_list") == 0) {
		if (!bt.secure) {
			*error_class = "state";
			(void)snprintf(error, error_len, "the link is not paired");
			return NULL;
		}
		bt.list_reads++;
	} else if (strcmp(op, "disconnect") == 0) {
		if (!bt.connected) {
			*error_class = "state";
			(void)snprintf(error, error_len, "no phone is connected");
			return NULL;
		}
		phone_gone(SIM_BT_HCI_ERR_REMOTE_USER_TERM, " (the phone closed the link)");
	} else {
		(void)snprintf(error, error_len, "\"op\" is connect, pair, read_list, disconnect or state");
		return NULL;
	}

	fields = cJSON_CreateObject();
	cJSON_AddItemToObject(fields, "bluetooth", sim_bt_state(true));
	return fields;
}
