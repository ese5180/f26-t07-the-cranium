/*
 * The simulated board, as the protocol (board_sim.c) drives it: sim_board.c.
 */

#ifndef SIM_BOARD_H_
#define SIM_BOARD_H_

#include <stdbool.h>
#include <stddef.h>

#include "cJSON.h"

/* A board fresh from the factory line: nothing stored, the network in range, the power off. */
void sim_board_reset(void);

/* What provisioning leaves on it: an ID, the cloud's settings, Wi-Fi, a key and a certificate. */
int sim_board_provision(const char *device);

/* The power: on boots through the bootloader, off loses the RAM at once. */
void sim_board_power(bool on);
bool sim_board_powered(void);
/* The application runs: powered, and the bootloader started it. */
bool sim_board_running(void);

/* The reset button. */
void sim_board_reset_pin(void);

/* The access point in range or not. */
void sim_board_network(bool in_range);

/* One step of the simulated time, sim_board_step_ms() long, which the caller has moved on. */
void sim_board_step(void);
int sim_board_step_ms(void);

/* Button 1 to 4, down or up. -EINVAL for another, -EALREADY if it is already so. */
int sim_board_button(int n, bool pressed);

/* A line typed on the serial console. -EAGAIN while the application does not run. */
int sim_board_console(const char *line);

/* The bluetooth command: a phone in the window (sim_bt.c). NULL with *error_class and error. */
cJSON *sim_board_bluetooth(const cJSON *command, const char **error_class, char *error, size_t error_len);

/* The pi command: a stand-in Pi on the board's SPI link (sim_pi.c). NULL with *error_class and error. */
cJSON *sim_board_pi(const cJSON *command, const char **error_class, char *error, size_t error_len);

/* LED changes as events. */
void sim_board_watch_leds(bool on);

cJSON *sim_board_state(void);

#endif /* SIM_BOARD_H_ */
