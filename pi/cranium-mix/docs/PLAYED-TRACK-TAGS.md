# Session played-track tags

CRANIUM keeps a track green after it has played on a main deck with that
channel's volume fader above zero. It does not require a minute of playback.
Loading, headphone cue audition, preview players, or playback with the channel
fader closed do not leave a played tag. Crossfader and master position do not
change this rule. Track identity is source-specific, not based on title text.

Currently playing tracks retain the existing bright green indication. A tagged
track uses the existing darker green after playback stops or another track is
loaded. Browse, playlists, search and tag-list views use the shared Library-owned
state. Changing pages or reloading the skin does not start a new session.

## Touch settings

In **MENU**, scroll to **BROWSER**:

- **PLAYED TRACK COLOR**: ON by default. OFF hides retained played coloring;
  tracking continues in memory so turning it back on restores this session's
  tags. The current-playback bright green indication remains available.
- **RESET PLAYED TAGS**: clears retained tags immediately and displays a count.
  It does not delete the listening history. A passage already playing with its
  fader open is held clear until that deck stops/restarts, closes/reopens its
  fader, loads a different track, or another deck plays the track. This prevents
  the next status update from silently undoing the reset. A currently playing
  row can still be bright green until stopped/unloaded.

Tags live only in application memory. Restarting CRANIUM, rebooting or powering
it off clears them, including after an unexpected restart. Only the ON/OFF
preference is saved. No played-color metadata is written to a music USB.

Rekordbox identities include the live USB session and Rekordbox track ID, so the
same record in multiple categories/playlists shares one tag without colliding
with another USB's record having the same numeric ID. Removing and reconnecting
a USB creates a new source session, so that source's tags are fresh. Plain-file
browser tracks use their full file URL. They do not alias unrelated records just
because the song names match.

## Implementation and validation

`rx3browserplayback.h` keeps the immediate `BrowserPlayedTags` ledger separate
from the existing 60-second listening ledger and its history list. Play,
cue-preview and channel-volume ControlProxy events are observed in the UI thread,
with the existing 100 ms availability check as a fallback. Brief plays between
polls are covered; no DSP, audio routing, controller mapping or master gain is
changed by this feature. Browser rows already repaint on the existing UI tick.

Native regressions cover immediate tags, closed/invalid faders, pause, unload,
two decks, source isolation, cue/preview exclusion, sub-polling play events,
reset while on air, a new deck playing the same track, preference persistence,
and fresh state after restart. Existing listening-time and color tests remain.
The real 800 x 480 app is also exercised through the touch utility table.
See `VALIDATION.md` for the final run results.

This intentionally follows the requested immediate tag rule rather than tying
it to the hardware RX3's approximately one-minute history rule. Pioneer confirms
played-track green behavior in its
[RX3 firmware notes](https://www.pioneerdj.com/en/news/2023/xdj-rx3-firmware-update-ver-115/).

## Power removal

Use **MENU → SYSTEM / DEVELOPER → SHUT DOWN**, confirm, and wait for shutdown to
finish before disconnecting power. This flushes pending settings/library/history
writes and unmounts storage. Read-only music USB mounting protects music exports,
but the internal SD still has writable system/app files. Sudden power removal
can lose unsaved data or corrupt storage; the
[Raspberry Pi hardware documentation](https://www.raspberrypi.com/documentation/computers/raspberry-pi.html)
explains power-loss storage-corruption risks. Session color tags are intentionally
cleared by either type of restart; orderly shutdown is about storage integrity.
