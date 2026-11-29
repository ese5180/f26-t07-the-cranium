/* Host build: the one macro of Zephyr's uuid.h that ble_relay_uuid.h uses, as Zephyr defines it. */
#ifndef HOST_STUB_BT_UUID_H_
#define HOST_STUB_BT_UUID_H_

#include <host_bt.h>

#define BT_UUID_128_ENCODE(w32, w1, w2, w3, w48)                                                    \
	(((w48) >> 0) & 0xFF), (((w48) >> 8) & 0xFF), (((w48) >> 16) & 0xFF), (((w48) >> 24) & 0xFF), \
		(((w48) >> 32) & 0xFF), (((w48) >> 40) & 0xFF), (((w3) >> 0) & 0xFF),                 \
		(((w3) >> 8) & 0xFF), (((w2) >> 0) & 0xFF), (((w2) >> 8) & 0xFF), (((w1) >> 0) & 0xFF), \
		(((w1) >> 8) & 0xFF), (((w32) >> 0) & 0xFF), (((w32) >> 8) & 0xFF),                    \
		(((w32) >> 16) & 0xFF), (((w32) >> 24) & 0xFF)

#endif /* HOST_STUB_BT_UUID_H_ */
