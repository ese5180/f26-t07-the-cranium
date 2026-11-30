# FLX4 channel LED calibration

The user reported early red indications on the FLX4 channel LEDs, with trim
and EQ centered, while the output clipping protection sounded much better.
No touchscreen meters are requested or added.

The earlier mapping converted a raw sample peak of 1.0 directly to MIDI 127
(red), and limited every lower value to MIDI 100. This skipped the FLX4's upper
orange stage entirely. Full-scale source peaks, including small decoder/EQ
overs, consequently looked like excessive deck gain even at unity trim.

The [manufacturer's MIDI list](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX4/DDJ-FLX4_MIDI_message_List_E1.pdf)
specifies the channel LED ranges: 38–64 first green, 65–86 second green,
87–100 first orange, 101–118 second orange and 119–127 red. The corrected
mapping uses every stage, with a **6 dB operating-reference allowance** before
warning red. This is CRANIUM's channel-warning calibration, not a claimed
Pioneer factory dB scale or a change to the audio signal.

| Raw floating-point deck peak | Relative peak | LED result |
| --- | --- | --- |
| 0 | Silence | Off |
| 0.25 | About −12 dB | Second green |
| 0.5 | About −6 dB | First orange |
| 1.0 | 0 dB | Upper orange (MIDI 101) |
| 1.41 | About +3 dB | Upper orange |
| About 1.99526 or greater | +6 dB or more | Red |

## Audio and measurement behavior

**This is a meter-reference correction, not additional physical output headroom.**
There is no attenuation, makeup gain, extra compression, changed limiter ceiling,
or processing change. A channel LED is now an operating-level warning rather
than an absolute 0 dBFS clipping indicator. A summed/EQ-boosted mix can still
engage output limiting while its individual channels remain below red.

The raw `cranium_peak` and legacy `peak_indicator` controls remain unchanged,
including raw over-unity readings. Output protection still guards physical
outputs with the existing −1 dBFS sample-peak limiter. The floating-point mixer
already passes over-unity samples to that protection; neither the LED reference
nor turning up a knob increases the DAC's physical maximum output level.

Native tests verify the actual FLX4 14-bit trim/EQ center messages select unity
gain on both decks, in either byte order. Trim is sample-transparent at unity.
The full-kill EQ uses an all-pass crossover, so its phase can change even at
unity; the new regression checks steady-state gain, rather than demanding an
identical waveform phase. Metering is verified to leave samples unmodified,
and the output guard remains transparent below its ceiling with its existing
lookahead delay. No production C++ audio source is changed by this update.

## Validation

- Root host checks pass: 56 helper tests, two collector tests, 18 JavaScript
  suites, package/preset/Windows checks and 40 XML parses.
- Meter tests sweep 10,201 input levels on each deck, verify all five physical
  LED stages and the warning boundary, cover invalid inputs/other groups, and
  fail if the meter writes any audio gain/parameter.
- ARM64 Bookworm release selection: 334 passed, 17 optional fixtures skipped,
  zero failures/errors; three existing tests remain disabled.
- Native tests retain master-volume, CFX, output-limiter, controller-startup,
  USB and RX3 coverage, plus the new unity/level-preservation checks.

The installer refreshes the existing isolated profile's FLX4 script with its
usual backup. Audio routing, other applications/profiles and the touchscreen
layout remain unchanged. Physical LED behavior still needs checking with the
real controller after transfer; automated tests validate the MIDI messages,
not a camera measurement of the LEDs. GitHub is unchanged.
