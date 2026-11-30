# CFX filter tuning

The previous CFX default used Mixxx's ordinary Filter effect. Its low-pass
cutoff could reach 13 Hz and its high-pass cutoff could reach 22,050 Hz.
Those endpoints remove almost all useful musical content on ordinary speakers.
It was already a second-order biquad filter (nominal 12 dB/octave), not a
brickwall filter. The useful range, rather than the filter order, was the issue.

Pioneer's [FLX4 manual](https://assets.ctfassets.net/q602vtcuu3w3/2vz7GMLHawLZBK6gWpCP9V/26bd62eef3eca3714ddb1d3396d30f7b/DDJ-FLX4_manual_EN.pdf)
and [filter support article](https://pioneer-support.zendesk.com/hc/en-us/articles/20061764386073-How-can-the-sound-be-changed-with-the-sound-color-filter)
document unchanged sound at center, decreasing low-pass cutoff to the left,
and increasing high-pass cutoff to the right. They do not specify numerical
endpoints or enough implementation detail to claim an exact DSP match.

## New default

The dedicated `org.cranium.effects.colorfilter` variant uses the same biquad
DSP, resonance default and transition ramps as the existing effect, with a
logarithmic cutoff sweep limited to:

- Full left: **80 Hz low-pass**, retaining sub-bass while cutting mids/highs.
- Center: **bypass**, retaining the original signal.
- Full right: **8 kHz high-pass**, retaining treble while cutting bass/mids.

These are CRANIUM tuning choices, not measured Pioneer specifications. A cutoff
is a gradual rolloff, not a boundary that deletes every frequency outside it.
No unfiltered audio is blended back in to fake audible endpoints. A track must
contain energy in the remaining band, and speakers/headphones must reproduce
it; no filter can guarantee audible sound for every source at either extreme.

The ordinary `org.mixxx.effects.filter` stays available with its original range
for Beat FX and other uses. The native CRANIUM startup selects the new variant
for both decks. The supplied RX3 FILTER preset is also updated, with a backup
of the previous profile copy; other presets and audio routing are preserved.
The controller's existing high-resolution CFX bindings are unchanged.

The 13/22,050 Hz values remain internal bypass sentinels for the inactive side
and center. They are no longer the active CFX sweep endpoints. The new DSP also
clamps out-of-range legacy preset values before using the tuned filter.

## Validation

The ARM64 Bookworm release selection passes **332 tests**, with 17 optional
fixture skips, zero failures/errors and three disabled tests. Tests render
real filter audio at 44.1, 48 and 96 kHz, verifying 40 Hz survives full-left,
12 kHz survives full-right, center retains unity, and the rolloff is gradual.
A 1,025-position sweep verifies monotonic cutoffs and deck independence.
A real engine-chain test checks both extremes without dry leakage, and exact
center transparency after moving through the extremes. The separate Beat FX
filter retains its original endpoints. Existing master-volume and limiter
tests are included in the release selection.

Host checks pass: 56 helper tests, two collector tests, 18 JavaScript suites,
Windows/preset/package contracts and 40 XML parses. Python helper checks also
pass under Bookworm. Physical FLX4/speaker listening remains a separate check
after the SD transfer. The native 800×480 Wayland app also passes 361 touchscreen
regression assertions and exits cleanly. Changes stay local; GitHub is unchanged.
