# Performance controls, November 21, 2026

This local update retains the quiet fullscreen appliance startup and existing
sound-output configuration. It does not change routing to the controller just
because a controller is connected. No GitHub publication is part of this update.

## Behavior

- REVERB loads into Beat FX at every application launch, with the effect off
  until ON/OFF is pressed. Preserve the saved wet level and channel selection;
  use MASTER if there is no selected route.
- Each positive FX SELECT Note On advances once through REVERB, ECHO, FLANGER,
  PHASER, FILTER, PITCH SHIFT, TREMOLO and GLITCH, then wraps. SHIFT reverses.
  Note Off messages, including positive release velocities, are ignored.
  Preserve the active state and selected channel when changing effect.
- Both CFX knobs start as FILTER: left is low-pass, right is high-pass and center
  is neutral. The application does not remap these knobs to a different effect.
- Q 1 / Q 2 toggle quantization independently. MT 1 / MT 2 toggle keylock
  independently: changing tempo preserves the original key while MT is on.
  All four start ON each application launch and light red when on.
- The quantize interval remains in Settings, QUANTIZE BEAT VALUE: 1, 1/2,
  1/4 or 1/8 beat. One beat is the default; valid saved choices are retained.
  Quantization uses the track's imported/available beat grid.
- Skin rebuilds and controller reconnects must not reset live Q, MT or FX choices.
  The old ZOOM / GRID / STATUS / BEAT FX sidebar tabs are removed. Waveform pinch
  and FLX4 encoder zoom remain available.

## Tempo ranges

The FLX4 SHIFT + BEAT SYNC button and per-deck SHORTCUT / MY SETTINGS choices
both use 6%, 10% and WIDE. WIDE is +/-100%: stopped at the slow end, normal
speed at center and twice original speed at the fast end. The 14-bit fader
mapping preserves exact center and both endpoints. Note Off releases do not
advance the range. Legacy 16/25% saved startup settings fall back to 6%; the
next range press also recovers unlisted live values to 6%. The underlying
rekordbox settings reader/writer still understands the original formats.

## Validation

The ARM64 Debian Bookworm build exercises startup defaults, independent deck
controls, saved quantization, skin/settings rebuild behavior, 103 queued
controller-thread FX presses with interleaved BEAT presses, and real low/high
pass filter DSP. The controller JavaScript tests cover forward/reverse cycling,
wraparound, routing/LED behavior, repeated presses and release velocities.

A real native app in an isolated 800 x 480 Wayland session verifies four visible
54 x 30 touch targets, all four startup states, REVERB selection, 80 independent
toggle clicks and fullscreen layout. The check captures the rendered interface.
No physical controller or speaker is attached to that software test.

Final test totals and package hashes are recorded in the local build handoff.
Physical Pi / FLX4 testing, audible effects/tempo tests and a sustained two-deck
session remain required. This update does not resolve heat, track-loading
stalls or analog audio clipping. Do not confuse software checks with a measured
live performance guarantee.
