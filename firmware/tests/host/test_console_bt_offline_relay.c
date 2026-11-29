/*
 * The console of a relay build (CONFIG_APP_BLE_RELAY): every test of test_console_bt_offline.c again, then that a
 * passkey stored or erased tells the relay once it is in storage (bt_ota_relay_passkey_changed()), and never for
 * a command that changed nothing.
 */

#define main console_bt_offline_main
#include "test_console_bt_offline.c"
#undef main

static int relay_told;

void bt_ota_relay_passkey_changed(void)
{
	fake_note_op("relay-told");
	relay_told++;
}

static void test_a_relay_on_offer_hears_of_each_passkey_stored(void)
{
	operating_board();
	relay_told = 0;

	command("BT_PASSKEY|284913|3F9C");
	CHECK_TEXT(final_line(), "OK passkey stored, advertising as Cranium-3F9C");
	CHECK(relay_told == 1);
	/* After it is in storage: the offer loads the passkey stored now. */
	CHECK(strstr(fake.ops, "bt-store") != NULL && strstr(fake.ops, "relay-told") != NULL &&
	      strstr(fake.ops, "bt-store") < strstr(fake.ops, "relay-told"));

	command("BT_OFFLINE|NEW");
	CHECK(relay_told == 2);
	CHECK(strstr(fake.ops, "bt-offline-new") < strstr(fake.ops, "relay-told"));

	command("BT_PASSKEY|CLEAR");
	CHECK_TEXT(final_line(), "OK passkey erased: each pairing now shows a new passkey here");
	CHECK(relay_told == 3);
}

static void test_a_relay_hears_nothing_of_a_passkey_that_was_not_stored(void)
{
	operating_board();
	relay_told = 0;

	bt.window_open = true;
	command("BT_PASSKEY|284913|3F9C");
	command("BT_OFFLINE|NEW");
	bt.window_open = false;

	bt.store_result = -EIO;
	command("BT_PASSKEY|284913|3F9C");
	bt.store_result = 0;

	fake.ota = OTA_TESTING;
	command("BT_PASSKEY|284913|3F9C");
	command("BT_OFFLINE|NEW");
	fake.ota = OTA_IDLE;

	command("BT_PASSKEY|111111|3F9C");
	CHECK(relay_told == 0);
}

int main(void)
{
	int offline = console_bt_offline_main();

	test_a_relay_on_offer_hears_of_each_passkey_stored();
	test_a_relay_hears_nothing_of_a_passkey_that_was_not_stored();

	printf("%d offline Bluetooth console checks with the relay, %d failed\n", checks, failed_checks);
	return offline == EXIT_SUCCESS && failed_checks == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
