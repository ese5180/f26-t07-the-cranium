/*
 * The simulated board's Bluetooth (sim_bt.c), as sim_board.c and the protocol drive it.
 */

#ifndef SIM_BT_H_
#define SIM_BT_H_

#include <stdbool.h>
#include <stddef.h>

#include "cJSON.h"

/* A new board: nothing in protected storage, the random numbers from the start. */
void sim_bt_reset(void);

/* What a reset clears: the window, the phone, and bt_passkey.c's RAM. Protected storage stays. */
void sim_bt_clear_ram(void);

/* main.c's bt_passkey_init(), in its place in the boot. */
void sim_bt_boot(void);

/* The window, the phone and the passkey, for the state command; only what is stored while off. */
cJSON *sim_bt_state(bool running);

/* The bluetooth command: op connect|pair|read_list|disconnect|state. NULL with *error_class and error. */
cJSON *sim_bt_command(const cJSON *command, const char **error_class, char *error, size_t error_len);

#endif /* SIM_BT_H_ */
