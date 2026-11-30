# Key browsing and live harmonic matches

In SOURCE, choose a Rekordbox USB, open BROWSE, and select KEY. The list contains
all 24 musical keys in harmonic-wheel order, including keys with no exact
tracks on that USB. This lets a playing key from another source still lead to
related songs. An UNKNOWN KEY row is available for missing/unrecognized tags.

The header shows the reference deck and its analyzed key. That key is green,
bold and marked with a green edge. Other keys within the widest compatible
range are also green. Selecting a blue row preserves its green text.

Touch a key to open four ranges, or touch a range in its right-hand preview to
open that result list directly. For example, a reference of Camelot 2A offers:

| Range | Included keys |
| --- | --- |
| Same key | 2A |
| Related 1 | 2A, 2B |
| Related 2 | 2A, 2B, 1A, 3A |
| Related 3 | 2A, 2B, 1A, 3A, 1B, 3B |

Rows display the actual key names using the application's current notation.
The key list also shows the alphanumeric code when it differs. Traditional,
enharmonic and alphanumeric metadata aliases are normalized for matching.
These four ranges follow
[rekordbox's published definitions](https://rekordbox.com/en/support/faq/rekordbox6/#faq-25754).
The RX3's manual also documents green related-key indicators for its master deck;
this is the requested touch-oriented implementation, not a claim of identical
RX3 firmware or pixel layout.

Choose a range to see every USB track in those keys, independent of BPM. The
right-hand preview is bounded to 12 rows for responsiveness; it does not limit
the complete result list. Within key results, KEY takes the existing GENRE
column's place. A compatible key cell is green; played-title green remains the
separate session-tag feature. Tracks are not marked played merely because their
key matches.

The FLX4 rotary selector can move through keys/ranges. Press to enter; BACK
returns from tracks to the chosen range, then to the original key. Touch works
through the same navigation and the deck LOAD controls are preserved.

## Reference behavior

A playing sync master takes priority, followed by the playing deck marked MASTER
by CRANIUM. With no explicit master, the current playing reference stays stable;
if it stops and the other deck plays, the reference follows that deck. A loaded
reference remains available while paused. Unloaded/unavailable tracks cannot
be references. If the chosen master has no key metadata, no false match is
borrowed from another deck.

Updates use the existing shared Library playback state and UI timers. Green
matches follow reference changes without moving your cursor or silently
replacing an open result list. Group green means every key in that group is
compatible with the current reference. An expanded group for a different anchor
can therefore be white even if some of its individual keys are compatible.

Matching uses the analyzed/loaded key, as displayed in the metadata browser.
It does not predict the audible harmonic result of disabling Master Tempo,
changing pitch or using additional key-shift features. Musical compatibility is
a guide, not a guarantee that every pair of recordings will sound good together.

## Implementation and checks

`rx3keybrowser.h` contains range/index/reference rules, with metadata-only cached
track-ID unions. `wrx3browserkeys.h` implements the real touch browser. No music
USB writes, audio processing, gain or routing changes are introduced.

Native coverage checks all 24 keys and wheel wraparound, published ranges,
metadata aliases and unknown keys, complete unions versus bounded previews,
cache invalidation, two-deck reference changes, real playback controls, selected
row color rendering and touch/back navigation at 800 x 480 and 1280 x 800.
See VALIDATION.md for final software results. Physical Pi/FLX4 acceptance is
performed after the SD update.
