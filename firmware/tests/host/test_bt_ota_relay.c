/*
 * Host-side tests of src/bt/bt_ota.c with the Bluetooth relay compiled in (CONFIG_APP_BLE_RELAY, firmware
 * 1.21.0): every test of bt_ota_passkey_tests again, then the relay's own gate: what the relay advertises and
 * under which name, that a relay link pairs only while the relay is offered, that it never gets an SMP command
 * or a pairing in a window, that three failed pairings end the offer, and that a passkey stored during an offer
 * is the one offered.
 */

#define CONFIG_APP_BLE_RELAY        1
#define TEST_BT_OTA_PASSKEY_NO_MAIN 1

#include "test_bt_ota_passkey.c"

static const uint8_t relay_uuid[16] = { BLE_RELAY_SERVICE_UUID_VAL };

/* A provisioned board with its own passkey, a minute without Wi-Fi: ble_relay.c offers the relay. */
static void relay_offered(void)
{
	board_with_its_own_passkey();
	fake.cloud_up = false;
	(void)atomic_set(&relay_link, 0);
	bt_ota_relay_offer(true);
	on_bt_ready(0);
	bt_ota_on_tick();
}

/* A phone comes for the relay and pairs with the board's own passkey. */
static void relay_phone_pairs(void)
{
	phone_connects();
	CHECK(atomic_get(&relay_link) == 1);
	CHECK(fake.security_requests == 1);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
	CHECK(fake.auth->app_passkey(&phone) == 284913);
	fake.auth->passkey_display(&phone, 284913);
	connection_callbacks.security_changed(&phone, BT_SECURITY_L4, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 1);
}

static void test_the_relay_is_advertised_under_the_passkeys_name(void)
{
	relay_offered();
	CHECK(own.opens == 1 && own.loaded);
	CHECK(fake.advertising == 1);
	CHECK(memcmp(fake.adv_uuid, relay_uuid, sizeof(relay_uuid)) == 0);
	CHECK(strcmp(name, "Cranium-3F9C") == 0);
}

/*
 * The apps connect only to the board advertising the name that BT_OFFLINE|NEW printed: a window earlier in this
 * boot, with no passkey or another one, must not leave its name on the relay's advertising.
 */
static void test_the_relays_name_follows_a_passkey_stored_since_the_last_window(void)
{
	board_with_its_own_passkey();
	own.state = BT_PASSKEY_STATE_NONE;
	open_by_hand();
	bt_ota_on_tick();
	CHECK(strcmp(name, "Cranium-ABAB") == 0);
	CHECK(bt_ota_on_button(APP_BUTTON_2, false, true));
	CHECK(window.phase == BT_OTA_CLOSED);

	/* BT_OFFLINE|NEW: "passkey ..., advertising as Cranium-3F9C". */
	own.state = BT_PASSKEY_STATE_SET;
	own.tag = 0x3f9c;
	fake.cloud_up = false;
	bt_ota_relay_offer(true);
	bt_ota_on_tick();
	CHECK(memcmp(fake.adv_uuid, relay_uuid, sizeof(relay_uuid)) == 0);
	CHECK(strcmp(name, "Cranium-3F9C") == 0);
}

/* docs/ble-relay.md: "A window that opens takes the radio: the relay's advertising stops and its phone is let go." */
static void test_button_1_during_a_relay_opens_a_window_and_the_relay_link_gets_nothing(void)
{
	relay_offered();
	relay_phone_pairs();

	hold_button_1();
	CHECK(window.phase == BT_OTA_OPEN);
	CHECK(strstr(fake.console, "the last phone has not gone yet") == NULL);
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.disconnects >= 1);

	/* Until on_disconnected() runs, the relay link is still up: its pairing opens nothing in the window. */
	CHECK(atomic_get(&secure) == 0);
	CHECK(read_list() != 0);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
	connection_callbacks.security_changed(&phone, BT_SECURITY_L4, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 0);
	CHECK(read_list() != 0);

	/* Once it has gone, the window's own phone pairs and is let in, as in any window. */
	phone_leaves();
	phone_pairs();
	CHECK(atomic_get(&secure) == 1);
	CHECK(read_list() == 0);
}

/* A pairing that is not LE Secure Connections at level 4 with a 16-byte key opens no relay link. */
static void test_a_relay_link_needs_a_full_strength_pairing(void)
{
	relay_offered();
	phone_connects();
	fake.info.security.enc_key_size = 7;
	connection_callbacks.security_changed(&phone, BT_SECURITY_L4, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 0);
	phone_leaves();

	phone_connects();
	fake.info.security.enc_key_size = KEY_SIZE_REQUIRED;
	fake.info.security.flags = 0;
	connection_callbacks.security_changed(&phone, BT_SECURITY_L4, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 0);
	phone_leaves();

	phone_connects();
	fake.info.security.flags = BT_SECURITY_FLAG_SC;
	connection_callbacks.security_changed(&phone, BT_SECURITY_L3, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 0);
	phone_leaves();
}

/* Paired for the relay, a link still gets no SMP command: those need a window. */
static void test_a_paired_relay_link_gets_no_command(void)
{
	relay_offered();
	relay_phone_pairs();
	CHECK(read_list() != 0);
	CHECK(command(MGMT_GROUP_ID_IMAGE, IMG_MGMT_ID_UPLOAD, MGMT_OP_WRITE) != 0);
}

/* Three wrong passkeys: each counts on the passkey's lock, and the offer ends with its passkey wiped. */
static void test_three_wrong_passkeys_end_the_offer(void)
{
	relay_offered();
	for (int i = 0; i < 3; i++) {
		phone_connects();
		CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
		CHECK(fake.auth->app_passkey(&phone) == 284913);
		fake.auth_info->pairing_failed(&phone, BT_SECURITY_ERR_AUTH_FAIL);
		phone_leaves();
	}
	CHECK(own.counted == 3);

	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(!own.loaded);
	CHECK(fake.advertising == 0);
	CHECK(strstr(fake.console, "3 failed pairings") != NULL);

	/* A fourth phone is turned away. */
	phone_connects();
	CHECK(atomic_get(&relay_link) == 0);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
}

/* No passkey of its own, or a locked one: nothing a phone could pair with, so nothing is offered. */
static void test_never_offered_without_the_boards_own_passkey_here_either(void)
{
	enum bt_passkey_state states[] = { BT_PASSKEY_STATE_NONE, BT_PASSKEY_STATE_LOCKED,
					   BT_PASSKEY_STATE_UNREADABLE };

	for (size_t i = 0; i < sizeof(states) / sizeof(states[0]); i++) {
		board_with_its_own_passkey();
		own.state = states[i];
		bt_ota_relay_offer(true);
		CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
		phone_connects();
		CHECK(atomic_get(&relay_link) == 0);
		CHECK(fake.auth == NULL ||
		      fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
	}
}

/*
 * BT_OFFLINE|NEW or BT_PASSKEY| during an offer (console_cmd.c): storing the passkey wipes the one the offer had
 * loaded, so the offer lets its phone go and goes on under the new passkey and its name.
 */
static void test_a_passkey_stored_during_an_offer_is_the_one_offered(void)
{
	int disconnects;

	relay_offered();
	relay_phone_pairs();
	disconnects = fake.disconnects;

	/* What bt_passkey_store() does to the passkey the offer had loaded. */
	own.loaded = false;
	own.passkey = 551207;
	own.tag = 0x1a2b;
	bt_ota_relay_passkey_changed();
	CHECK(fake.disconnects > disconnects);
	CHECK(atomic_get(&secure) == 0);

	/* Until it has gone, the offer waits, and that phone pairs with nothing. */
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);

	phone_leaves();
	bt_ota_on_tick();
	CHECK(own.loaded);
	CHECK((atomic_get(&gate) & GATE_RELAY) != 0);
	CHECK(fake.advertising == 1);
	CHECK(memcmp(fake.adv_uuid, relay_uuid, sizeof(relay_uuid)) == 0);
	CHECK(strcmp(name, "Cranium-1A2B") == 0);

	/* The next phone pairs with the passkey stored now. */
	phone_connects();
	CHECK(atomic_get(&relay_link) == 1);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
	CHECK(fake.auth->app_passkey(&phone) == 551207);
}

/* Erased during an offer: nothing a phone could pair with, so the offer ends. */
static void test_a_passkey_erased_during_an_offer_ends_it(void)
{
	relay_offered();
	own.state = BT_PASSKEY_STATE_NONE;
	own.loaded = false;
	bt_ota_relay_passkey_changed();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.advertising == 0);

	phone_connects();
	CHECK(atomic_get(&relay_link) == 0);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
}

/* No offer, nothing to do: a window keeps its own passkey (console_cmd.c refuses while one is open). */
static void test_a_passkey_stored_with_no_offer_changes_nothing(void)
{
	board_with_its_own_passkey();
	bt_ota_relay_offer(false);
	bt_ota_relay_passkey_changed();
	bt_ota_on_tick();
	CHECK(atomic_get(&gate) == 0);
	CHECK(own.opens == 0 && own.closes == 0);
	CHECK(fake.advertising == 0);

	/* Nor once ble_relay.c has ended its offer: Wi-Fi is back. */
	relay_offered();
	bt_ota_relay_offer(false);
	bt_ota_relay_passkey_changed();
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.advertising == 0);
}

/* Three failed pairings that cost the passkey nothing (an SMP timeout, a phone gone mid-pairing) end the offer. */
static void three_failures_that_lock_nothing(void)
{
	for (int i = 0; i < 3; i++) {
		phone_connects();
		CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
		fake.auth_info->pairing_failed(&phone, BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
		phone_leaves();
	}
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(own.counted == 0 && own.state == BT_PASSKEY_STATE_SET);
}

/*
 * ble_relay.c still offers the relay (Wi-Fi is still down), so it starts no new offer. BT_OFFLINE|NEW prints
 * "advertising as Cranium-1A2B": the new passkey is offered.
 */
static void test_a_passkey_stored_after_three_failures_is_offered(void)
{
	relay_offered();
	three_failures_that_lock_nothing();

	own.loaded = false;
	own.passkey = 551207;
	own.tag = 0x1a2b;
	bt_ota_relay_passkey_changed();
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) != 0);
	CHECK(fake.advertising == 1);
	CHECK(strcmp(name, "Cranium-1A2B") == 0);
	phone_connects();
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
	CHECK(fake.auth->app_passkey(&phone) == 551207);
}

/* An offer after one that three failures ended gets its three tries again, with the passkey loaded for it. */
static void test_a_later_offer_starts_with_no_failures(void)
{
	relay_offered();
	three_failures_that_lock_nothing();

	/* Wi-Fi came back and went again. */
	bt_ota_relay_offer(false);
	bt_ota_relay_offer(true);
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) != 0);
	phone_connects();
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
	CHECK(fake.auth->app_passkey(&phone) == 284913);
}

/*
 * As test_a_phone_from_the_last_window_gets_no_way_into_the_next: the host cannot disconnect the phone that paired
 * with the old passkey (out of buffers, say). The tick keeps at it, that phone pairs with nothing, also a pairing
 * it had under way with the old passkey, and the new passkey is offered once it has gone.
 */
static void test_the_phone_of_the_old_passkey_does_not_stay(void)
{
	int disconnects;

	relay_offered();
	phone_connects();
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
	CHECK(fake.auth->app_passkey(&phone) == 284913);

	fake.disconnect_result = -ENOBUFS;
	own.loaded = false;
	own.passkey = 551207;
	own.tag = 0x1a2b;
	bt_ota_relay_passkey_changed();
	connection_callbacks.security_changed(&phone, BT_SECURITY_L4, BT_SECURITY_ERR_SUCCESS);
	CHECK(atomic_get(&secure) == 0);

	disconnects = fake.disconnects;
	bt_ota_on_tick();
	bt_ota_on_tick();
	CHECK(fake.disconnects >= disconnects + 2);
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_PAIR_NOT_ALLOWED);

	fake.disconnect_result = 0;
	phone_leaves();
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) != 0);
	CHECK(fake.advertising == 1);
	CHECK(strcmp(name, "Cranium-1A2B") == 0);
}

/*
 * As test_the_phone_of_the_old_passkey_does_not_stay: the third failed pairing's phone cannot be disconnected (out
 * of buffers, say). The offer ends at once with its passkey wiped, and the tick keeps at that phone until it has gone.
 */
static void test_a_phone_that_failed_three_times_does_not_stay(void)
{
	int disconnects;

	relay_offered();
	for (int i = 0; i < 3; i++) {
		phone_connects();
		CHECK(fake.auth->pairing_accept(&phone, NULL) == BT_SECURITY_ERR_SUCCESS);
		if (i == 2) {
			fake.disconnect_result = -ENOBUFS;
		}
		fake.auth_info->pairing_failed(&phone, BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
		connection_callbacks.security_changed(&phone, BT_SECURITY_L1, BT_SECURITY_ERR_PAIR_NOT_ALLOWED);
		if (i < 2) {
			phone_leaves();
		}
	}

	disconnects = fake.disconnects;
	bt_ota_on_tick();
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(!own.loaded);
	CHECK(strstr(fake.console, "3 failed pairings") != NULL);
	CHECK(fake.disconnects >= disconnects + 2);

	fake.disconnect_result = 0;
	phone_leaves();
	bt_ota_on_tick();
	CHECK((atomic_get(&gate) & GATE_RELAY) == 0);
	CHECK(fake.advertising == 0);
}

int main(void)
{
	run_bt_ota_passkey_tests();

	test_the_relay_is_advertised_under_the_passkeys_name();
	test_the_relays_name_follows_a_passkey_stored_since_the_last_window();
	test_button_1_during_a_relay_opens_a_window_and_the_relay_link_gets_nothing();
	test_a_relay_link_needs_a_full_strength_pairing();
	test_a_paired_relay_link_gets_no_command();
	test_three_wrong_passkeys_end_the_offer();
	test_never_offered_without_the_boards_own_passkey_here_either();
	test_a_passkey_stored_during_an_offer_is_the_one_offered();
	test_a_passkey_erased_during_an_offer_ends_it();
	test_a_passkey_stored_with_no_offer_changes_nothing();
	test_a_passkey_stored_after_three_failures_is_offered();
	test_a_later_offer_starts_with_no_failures();
	test_the_phone_of_the_old_passkey_does_not_stay();
	test_a_phone_that_failed_three_times_does_not_stay();

	printf("%d Bluetooth update checks with the relay, %d failed\n", checks, failures);
	return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
