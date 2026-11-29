/* Our own diagnostics (#365) on the simulated board, with src/own: sim_own.c and sim_own_crash.c. */
#ifndef SIM_OWN_H_
#define SIM_OWN_H_

#include <stdbool.h>
#include <stdint.h>

void sim_own_crash_restart(void);
void sim_own_crash_power_lost(void);
void sim_own_crash_usage_fault(uint32_t pc);
void sim_own_crash_peek(bool *valid, bool *sent, unsigned int *lost, uint32_t *pc, int *strays);
void sim_own_restart(void);
void sim_own_ack_lost(bool lost);
void sim_own_reset_cause(const char *reason);
int sim_board_crash(uint32_t pc);

#endif
