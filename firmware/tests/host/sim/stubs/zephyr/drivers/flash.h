/*
 * Host build: the flash driver API, as far as src/ota/golden_promote.c uses it on the external flash.
 * The board simulator's sim_hal.c defines these, for the two golden sectors.
 */
#ifndef SIM_STUB_FLASH_H_
#define SIM_STUB_FLASH_H_

#include <stddef.h>
#include <sys/types.h>

#include <zephyr/device.h>

int flash_read(const struct device *dev, off_t offset, void *data, size_t len);
int flash_write(const struct device *dev, off_t offset, const void *data, size_t len);
int flash_erase(const struct device *dev, off_t offset, size_t size);

#endif
