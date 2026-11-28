/*
 * The Bluetooth relay's GATT UUIDs (src/bt/ble_relay.h), apart from it so that what includes ble_relay.h needs
 * nothing of Zephyr's Bluetooth headers. The apps hold the same (RelayProtocol in both).
 */

#ifndef BLE_RELAY_UUID_H_
#define BLE_RELAY_UUID_H_

#include <zephyr/bluetooth/uuid.h>

/* D38F3C14-34A8-4CDD-8E9A-BDB7FE83A2F0 the service, ...3C15... its PSM characteristic. */
#define BLE_RELAY_SERVICE_UUID_VAL BT_UUID_128_ENCODE(0xd38f3c14, 0x34a8, 0x4cdd, 0x8e9a, 0xbdb7fe83a2f0)
#define BLE_RELAY_PSM_UUID_VAL     BT_UUID_128_ENCODE(0xd38f3c15, 0x34a8, 0x4cdd, 0x8e9a, 0xbdb7fe83a2f0)

#endif /* BLE_RELAY_UUID_H_ */
