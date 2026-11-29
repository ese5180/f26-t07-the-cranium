/* The board's power: see supply.h. */

#include "supply.h"

#include <zephyr/kernel.h>
#include <hal/nrf_saadc.h>
#include <hal/nrf_usbreg.h>

bool supply_usb_present(void)
{
	return (nrf_usbreg_status_get(NRF_USBREGULATOR) & NRF_USBREG_STATUS_VBUSDETECT_MASK) != 0;
}

static bool saadc_wait(nrf_saadc_event_t event)
{
	for (int us = 0; us < 1000; us++) {
		if (nrf_saadc_event_check(NRF_SAADC, event)) {
			nrf_saadc_event_clear(NRF_SAADC, event);
			return true;
		}
		k_busy_wait(1);
	}
	return false;
}

uint32_t supply_millivolts(void)
{
	static nrf_saadc_value_t sample;
	const nrf_saadc_channel_config_t config = {
		.resistor_p = NRF_SAADC_RESISTOR_DISABLED,
		.resistor_n = NRF_SAADC_RESISTOR_DISABLED,
		.gain = NRF_SAADC_GAIN1_6,
		.reference = NRF_SAADC_REFERENCE_INTERNAL,
		.acq_time = NRF_SAADC_ACQTIME_10US,
		.mode = NRF_SAADC_MODE_SINGLE_ENDED,
		.burst = NRF_SAADC_BURST_DISABLED,
	};
	bool ok;

	sample = 0;
	nrf_saadc_int_disable(NRF_SAADC, NRF_SAADC_INT_ALL);
	nrf_saadc_event_clear(NRF_SAADC, NRF_SAADC_EVENT_STARTED);
	nrf_saadc_event_clear(NRF_SAADC, NRF_SAADC_EVENT_END);
	nrf_saadc_event_clear(NRF_SAADC, NRF_SAADC_EVENT_STOPPED);
	nrf_saadc_resolution_set(NRF_SAADC, NRF_SAADC_RESOLUTION_12BIT);
	nrf_saadc_oversample_set(NRF_SAADC, NRF_SAADC_OVERSAMPLE_DISABLED);
	nrf_saadc_channel_init(NRF_SAADC, 0, &config);
	nrf_saadc_channel_input_set(NRF_SAADC, 0, NRF_SAADC_INPUT_VDD, NRF_SAADC_INPUT_DISABLED);
	nrf_saadc_buffer_init(NRF_SAADC, &sample, 1);
	nrf_saadc_enable(NRF_SAADC);

	nrf_saadc_task_trigger(NRF_SAADC, NRF_SAADC_TASK_START);
	ok = saadc_wait(NRF_SAADC_EVENT_STARTED);
	if (ok) {
		nrf_saadc_task_trigger(NRF_SAADC, NRF_SAADC_TASK_SAMPLE);
		ok = saadc_wait(NRF_SAADC_EVENT_END);
	}
	nrf_saadc_task_trigger(NRF_SAADC, NRF_SAADC_TASK_STOP);
	(void)saadc_wait(NRF_SAADC_EVENT_STOPPED);
	nrf_saadc_channel_input_set(NRF_SAADC, 0, NRF_SAADC_INPUT_DISABLED, NRF_SAADC_INPUT_DISABLED);
	nrf_saadc_disable(NRF_SAADC);

	if (!ok || sample <= 0) {
		return 0;
	}
	/* 12 bits over 0.6 V x 6. */
	return ((uint32_t)sample * 3600U) / 4096U;
}
