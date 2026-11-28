/*
 * The board simulator: the little of Zephyr's SPI API that src/pi/pi_link.c uses, the nRF5340's SPIS
 * peripheral as the Raspberry Pi's SPI target. sim_pi.c keeps the buffers that pi_link.c arms and
 * clocks a stand-in Pi's transfer through them.
 */
#ifndef SIM_STUB_SPI_H_
#define SIM_STUB_SPI_H_

#include <stddef.h>
#include <stdint.h>

struct device;

#define SPI_OP_MODE_SLAVE  (1U << 0)
#define SPI_WORD_SET(bits) ((uint32_t)(bits) << 5)
#define SPI_TRANSFER_MSB   0U

struct spi_config {
	uint32_t operation;
};

struct spi_buf {
	void *buf;
	size_t len;
};

struct spi_buf_set {
	const struct spi_buf *buffers;
	size_t count;
};

typedef void (*spi_callback_t)(const struct device *dev, int result, void *data);

int spi_transceive_cb(const struct device *dev, const struct spi_config *config,
		      const struct spi_buf_set *tx_bufs, const struct spi_buf_set *rx_bufs,
		      spi_callback_t callback, void *userdata);

#endif
