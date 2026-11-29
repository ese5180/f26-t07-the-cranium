/*
 * The board's power, for the hourly heartbeat: our own (own_heartbeat.c) and, in a build with Memfault,
 * Memfault's (src/mflt/mflt.c). From 1.22.0 here; before, in mflt.c.
 *
 * The DK has no battery: it runs from USB. So in place of a state of charge, the heartbeat says
 * whether the USB regulator sees VBUS, and the supply voltage VDD in mV, one sample of the SAADC
 * against its internal reference (gain 1/6, so 3.6 V full scale), not calibrated. Both
 * peripherals are non-secure under TF-M, and nothing else here uses the SAADC.
 */

#ifndef SUPPLY_H_
#define SUPPLY_H_

#include <stdbool.h>
#include <stdint.h>

/* Whether the USB regulator sees VBUS. */
bool supply_usb_present(void);

/* The supply in mV, or 0 if the SAADC did not answer. Busy-waits up to about 3 ms. */
uint32_t supply_millivolts(void);

#endif /* SUPPLY_H_ */
