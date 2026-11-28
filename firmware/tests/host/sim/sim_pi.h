/*
 * The simulated board's Raspberry Pi link (sim_pi.c), as sim_board.c and the protocol drive it. In a
 * simulator built without it (SIM_PI unset: a firmware with no src/pi), the state is NULL and the
 * command answers unsupported.
 */

#ifndef SIM_PI_H_
#define SIM_PI_H_

#include <stdbool.h>
#include <stddef.h>

#include "cJSON.h"

/* A new board: a new SD card in the slot. */
void sim_pi_reset(void);

/* What a reset clears: pi_link.c's RAM, the peripheral's buffers, READY. The card stays. */
void sim_pi_clear_ram(void);

/* main.c's pi_link_start(), in its place in the boot. */
void sim_pi_boot(void);

/* The link's work, when a transfer or a retry scheduled it. */
void sim_pi_step(void);

/* "link" (the message link of #58), "delta" (with Pi delta and OS updates' requests), or NULL. */
const char *sim_pi_level(void);

/* The link's counts, READY, the last np and hb; only the card while the board is off. NULL without it. */
cJSON *sim_pi_state(bool running);

/* The pi command: op transfer|state|card. NULL with *error_class and error. */
cJSON *sim_pi_command(const cJSON *command, const char **error_class, char *error, size_t error_len);

#endif /* SIM_PI_H_ */
