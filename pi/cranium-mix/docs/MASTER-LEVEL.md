# FLX4 Master Level

The FLX4 Master Level knob sends 14-bit MIDI on status `B6`: CC `08` is MSB
and `28` is LSB. The RX3 preset now maps both to `[Cranium],master_level`.
This follows the manufacturer's
[MIDI message list](https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX4/DDJ-FLX4_MIDI_message_List_E1.pdf).
Mixxx's stock preset leaves the master knob to hardware, explaining why it
previously had no effect on the Pi jack. See the
[Mixxx FLX4 guide](https://manual.mixxx.org/2.5/en/hardware/controllers/pioneer_ddj_flx4.html).

## Behavior

- Full counterclockwise: silence, exactly zero output after the short ramp.
- Full clockwise: unity gain, 0 dB of additional software gain or attenuation.
- Intermediate positions use an audio-style squared-amplitude curve: roughly
  -12 dB halfway and -5 dB at three quarters. Full volume is not made quieter.
- A five-millisecond, stereo-linked gain ramp avoids abrupt MIDI volume steps.
  It adds no audio buffering/latency and allocates nothing in the callback.
- This controls physical **master outputs**, including the Pi's 3.5 mm output
  and external USB DACs. Headphone cue, recording, booth and deck trim/EQ remain
  independent. Existing output limiting remains active before this attenuation.
- FLX4 RCA channels 1–2 retain hardware Master Level control. The software
  attenuation is bypassed on those channels to avoid applying the same knob
  twice. A master route assigned to its headphone pair is controlled in software.
- Audio routing is not changed when connecting a controller or turning the knob.

The control starts at unity until a physical position is received, preserving
the prior output level when no controller is connected. The existing startup
position query remains in place. Route initialization uses the current received
level directly, avoiding a full-volume burst when opening a device at mute.
Disconnecting the controller does not silently raise the saved runtime level.

The installer updates the isolated profile's complete FLX4 preset with a backup
named `Pioneer-DDJ-FLX4-RX3.midi.xml.before-master-level`. Audio settings, other
presets and the original Mixxx/BiteDJ profiles are preserved.

0 dB here means **unity gain**, not 0 dBFS output peaks or a guaranteed speaker
loudness. Existing deck/master gain staging still matters; this knob does not
repair a clipped source recording or override the output limiter.

## Validation

The source includes checks for all 16,384 knob positions, exact mute/unity,
monotonic response, linked stereo, ramp continuity across audio blocks, native
14-bit MIDI in either byte order, Pi stereo/mono composition, unchanged cue and
source buffers, FLX4 hardware-control bypass, and route initialization/reset.
The profile migration checks backup/idempotence and preservation of audio setup.

The ARM64 Bookworm Release selection passes 329 tests with 17 optional fixture
skips, zero failures/errors; three existing tests remain disabled. It includes
the full native MIDI-controller suite as well as existing engine, limiter,
controller-startup, USB and RX3 checks. Host checks pass 55 Python helper tests,
two collector tests, 18 JavaScript controller suites and the existing package,
preset, Windows and 40 XML checks. The native app also passes 361 assertions
in an isolated 800×480 Wayland session and exits cleanly.

Software checks and package fingerprints are recorded separately from physical
acceptance. After installation, test Pi-jack audio with one loaded deck: minimum
should mute, maximum should match the previous full output, and a slow sweep
should sound smooth. Repeat with RCA when available to verify the hardware path
is not attenuated twice. Startup position reporting also needs this hardware
check. GitHub is not changed as part of this local iteration.
