# Output protection with normal playback level preserved

This is the volume-preserving revision of the prepared clipping update. The
prior, uninstalled candidate applied a fixed 15 dB deck reduction. The user
correctly rejected that tradeoff because the Pi's 3.5 mm output already felt
quiet. That fixed reduction has been removed. Do not deploy the superseded
15 dB candidate.

## What the trace establishes

The engine already processes the mix as floating-point samples, which can carry
levels above 1.0 internally. A permanent input pad was not required to preserve
that processing headroom. The concrete digital clipping path was at the sound
device: output conversion hard-clamped samples above full scale with no final
limiter ahead of the clamp. That flattens the waveform instead of managing gain.

The physical report was one or two decks, Pi 3.5 mm output, centered trim and
bass boosted above center, with distortion improving as trim/bass were reduced.
This is consistent with overload, but it does not establish every device's
analogue gain or the actual acoustic cause. A hot digital mix can clip while a
later low device/output gain makes the overall sound quiet. Those stages must
be measured rather than compensated with an arbitrary pad or boost.

## Current behavior

- No fixed deck attenuation or output makeup gain. EnginePregain retains the
  original unity-trim behavior, ReplayGain and vinyl-speed compensation.
- Below the protection ceiling, each physical output is unchanged except for
  the fixed lookahead delay. Native tests compare exact output samples and RMS
  energy with the original signal, not just an isolated limiter function.
- Peaks that exceed -1 dBFS receive smooth stereo-linked gain reduction before
  device conversion. The limiter uses ~2 ms audio delay, 1 ms gain smoothing,
  50 ms hold and 200 ms release. It is a sample-peak limiter, not a certified
  true-peak limiter. A near-full-scale track can require about 1 dB reduction
  to meet that ceiling; there is no blanket 15 dB loss.
- Each configured physical output group is independent, including Pi stereo,
  mono, FLX4 main and cue, booth and routed deck/bus outputs. One overloaded
  group does not turn down an unrelated cue group. Recording/broadcast samples
  are protected separately before sidechain consumption.
- Fixed buffers and an allocation-free, lock-free sample loop handle variable
  blocks/read offsets and sample rates. Bit-level finite checks work with the
  engine's fast-math Release flags. Hardware buffer sizes/routing are unchanged.
- FLX4 metering uses real per-deck peaks and a dBFS mapping in appliance mode,
  reserving the top MIDI level for internal overload. The stock mapping retains
  its original callback. Physical LED thresholds still require verification.
- A bounded startup check only removes positive hardware boost on the verified
  bcm2835 Headphones card and verifies the result. Lower saved levels are not
  raised; USB/HDMI/FLX4 output controls are untouched. The installer also captures
  saved software gain settings and the actual analogue mixer reading before
  this check, so a low device volume
  can be diagnosed. No present hardware mixer level has been assumed or measured
  from the offline Mac.

Full-scale music plus EQ boosts or two-deck overlap can engage the limiter.
Heavy overload still means gain reduction and potentially audible compression;
no finite output can provide unlimited clean gain. A red indication remains a
reason to check gain staging, even though the protected digital output does not
hard-clip. This cannot repair already clipped source audio or certify the Pi
analogue jack, cable, speaker input or amplifier without a physical test.

## Validation

The prior transparent/overload, stereo, mono, sample-rate, variable-block,
non-finite and waveform-shape tests are retained. The new acceptance cases prove
that unity trim preserves the original track and normal Pi-style device output
preserves sample level and RMS energy. Actual Biquad EQ plus aligned two-deck
boosts now deliberately test limiting, instead of demanding low output via a
fixed pad.

The standalone ARM64 DSP measurements are unchanged: at 48 kHz, input peak 3.0,
steady-state generated-sine THD+N was below 0.001% at 40, 440 and 10000 Hz,
versus roughly 31% for hard clipping. Normal peak-0.3 signals pass unchanged.
These are software measurements in the builder VM, not physical listening,
true-peak certification or Pi DAC/FLX4 RCA performance measurements.

The revision retains USB protection, internal history, Q/MT/FX/WIDE behavior and
appliance startup. The damaged music USB remains untouched. Package hashes and
final native/host/GUI totals are in the private build handoff. It is prepared
for a future SD transfer, with actual one/two-deck Pi listening and device-level
inspection still required before the demo.
