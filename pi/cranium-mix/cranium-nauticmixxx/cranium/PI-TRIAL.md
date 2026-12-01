# CRANIUM 800×480 Pi build

This trial uses the 1280×800 reference layout with a persistent touch toolbar.
The built-in live widget scaler fits the native 800×480 screen and fills the
viewport; metrics/fonts use the limiting 0.60 factor and flexible widths fill
the remaining width. The middle pad-mode/Hot Cue strip is hidden; controller
pad functions remain available. SOURCE, BROWSE, TAG LIST, PLAYLIST, SEARCH,
MENU and INFO stay at the top. Tap an active navigation button again to return
to performance; a different navigation button switches sections. There is no
separate PERFORM button. Search's keyboard hides on return to performance.
Startup artwork is reduced to fit the display. Touch/text usability
and physical Pi audio still need testing.

This package also includes appliance startup revision 1: quieter boot, one USB
automounter, desktop keyboard only in Developer Mode, and a short low-priority
performance capture after login. Early boot can be black until graphics starts.
No measured speed/audio improvement is claimed before hardware testing. The
app, audio buffers, CPU governor, kernel and display overlays are preserved.

## First boot

Insert the safely ejected SD in the powered-off Pi, connect the display, FLX4
computer/data USB port and power. Allow several minutes and one automatic
reboot for the offline installation. Cranium is selected after a successful
install. Its separate profile is `~/.cranium-nauticmixxx`; working audio settings
are copied if available, and the FLX4 RX3 preset is selected for known FLX4 ports.

Normal startup shows the CRANIUM background and application without a desktop
bar. MENU opens embedded Controller, Audio and System settings. Desktop tools
are available through MENU → SYSTEM / DEVELOPER → DEVELOPER TOOLS; hold the
entry button for two seconds. Developer Mode resets on the next boot. Use
RETURN TO CRANIUM MODE to restore the normal interface. A USB keyboard recovery
shortcut, Ctrl+Alt+D, is retained. The original desktop config is saved as
`~/.config/sway/cranium-desktop.conf`; working BiteDJ and Mixxx apps remain
available for developer testing. Startup logs remain at
`~/.local/state/cranium/nauticmixxx.log` and installer results at `CNUPDATE/`.

## First checks

1. Confirm the entire performance view fits, with no desktop title bar.
2. Insert the music USB and open SOURCE/BROWSE. For the FLX4 preset, BROWSE press
   opens/enters, encoder turn selects, SHIFT+BROWSE goes BACK, SHIFT+LOAD1 opens
   SOURCE, and LOAD1/LOAD2 load the selected track into each deck.
3. Check playlist/key categories, SEARCH and its built-in keyboard. Tap SEARCH
   again to return to performance and hide the keyboard; verify BROWSE and
   SOURCE also open and close with the same button.
4. Check touch hit targets and text, each deck, audio/headphone cue, and playback
   before judging whether this simple scaled version is usable.

Dragging a track from the USB browser onto either deck now keeps the same
Rekordbox grid, key and saved cues as loading with the controller. A single
tap enters a playlist or playlist folder. The selected browser row has a
compact HOT CUES summary with exported A–H positions, including saved loops;
tracks with no exported Hot Cues are identified explicitly. The performance
key is labelled KEY in each deck's left information rail.

Pinch the large central performance waveforms to zoom: fingers apart zooms
in; fingers together zooms out, in any orientation. Zoom follows finger
separation continuously, so a longer pinch covers several levels without
lifting. Far-out levels use coarser 10/8/6 steps; close-up levels retain
single-step precision. Both decks follow together. Central touch/mouse drags cannot
move a playing track; one-finger scrubbing remains available while paused.
The small lower left/right overview waveforms remain clickable and draggable
during playback. This update unlocks their Needle Lock preference once and
backs up the previous profile; later manual preference changes are preserved.

If FLX4 audio or mapping is not selected, open Sound Hardware/Controllers in
Preferences and choose the FLX4 and `Pioneer DDJ-FLX4 - NauticMixxx RX3 browser`.

Use Developer Tools to access the desktop and trial apps. Normal boot always
opens CRANIUM; the old boot app-selector text file does not override kiosk mode.
To recover a text login, create an empty `cranium-console-enabled` file on the
boot volume, then boot with a keyboard. Startup backups and the exact restore
command are recorded in `CNUPDATE/install-result.json`.

This package preserves the Pi's native graphics/Wayland/C/C++ runtime; there
is no need to repeat the original BiteDJ library-move correction. No OS reflash
or internet connection is needed. Source remains editable in the CRANIUM
Mix monorepo on the Mac; putting the SD in the Mac does not update
it unless the package staging/install workflow is run.

## DDJ-FLX4 and audio setup

The FLX4 channel LEDs now use the complete green/orange/red ladder. Normal
full-scale source peaks show upper orange, with red warning at +6 dB above
that operating reference. This corrects the previous early warning without
lowering playback volume or changing the output limiter. It does not increase
the physical output ceiling. Raw peak diagnostics remain unchanged, and no
touchscreen meters are added. See `docs/DECK-METER.md` in the source.

The default CFX/filter knobs now stop at 80 Hz low-pass (full left) and 8 kHz
high-pass (full right), retaining useful sub-bass/treble rather than sweeping
to the edges of hearing. Center remains unchanged. This is the same gradual
12 dB/octave biquad DSP with a tuned range; the separate Beat FX filter keeps
its full range. The RX3 FILTER preset is refreshed with a backup. Audibility
at either extreme still depends on the track and speakers. See
`docs/COLOR-FILTER.md` in the source for the research and validation.

MASTER LEVEL now controls the selected master output from silence at minimum
to unity gain (0 dB) at maximum, with smooth changes. The Pi jack and external
DACs use software volume; FLX4 RCA channels 1–2 retain their hardware volume
without doubling the attenuation. Headphone cue and recording levels remain
independent. The installer updates the existing FLX4 preset with a backup and
keeps your selected audio device. See `docs/MASTER-LEVEL.md` in the source.

This build adds boot-only FLX4 USB recovery before graphical login. If the
controller is missing, the Pi 4 USB ports may power off together for one second
only after all attached USB storage has been protected, unmounted and safely
ejected through UDisks. Incomplete/unready removal, an active user session
or a running DJ app blocks recovery. The safe reset runs after UDisks is ready
and before graphical login; drives then reconnect under read-only protection.
It does not restart the Pi on normal
boots or change your selected audio output. The one automatic reboot mentioned
above is only for installing an update. Physical cold-boot input still needs
testing; the outcome is recorded in `CNUPDATE/usb-startup.json`.

Controller Setup now reports whether input was actually received, separately
from a MIDI stream being open. Press a controller button to confirm input.
CHECK CONNECTION performs a fresh MIDI scan when no MIDI controller is open;
it never cycles USB power during use. See `docs/FLX4-BOOT-USB.md` in the source
checkout for guard conditions, recovery override and validation limits.

## Protected USB removal and shutdown

In performance mode, SHUT DOWN beneath INFO turns red and says CONFIRM on the
first tap. Tap again within five seconds to begin safe shutdown. Waiting or
leaving performance mode cancels confirmation. The second tap opens embedded
shutdown progress and uses the same USB checks as MENU → SYSTEM → SHUT DOWN;
no third tap or desktop window is needed. Stop playback and recording first.

Music sources must pass both kernel block-device and filesystem read-only
checks before appliance browsing. History and diagnostics stay on internal
storage. SOURCE → EJECT USB unloads stopped tracks, unmounts every partition on
that physical drive, requests device-specific safe removal and verifies it.
Only then does it show Safe to remove. Busy/error/timeout means keep it connected.

MENU → SYSTEM → SHUT DOWN also unloads tracks and verifies every USB partition
is unmounted before requesting OS shutdown. Stop playback and recording first,
confirm shutdown, then wait for shutdown/activity to finish before unplugging
power. If removal fails, shutdown is stopped and the error remains visible.
This does not repair an already damaged filesystem or protect the writable
system card from pulling power. Use a spare known-good export for first checks.

The first installation boot uses a temporary owned recovery-disable marker so
the old boot helper cannot reset a connected drive before the new guard is
installed. Developer recovery overrides are preserved. With music storage
attached, recovery first requires verified safe drive removal; verify actual
controller input and USB browsing after cold boot. Normal MIDI discovery and
hot-plug retries remain. See `docs/FLX4-BOOT-READINESS.md` in the source.

Tap MENU → CONTROLLER SETUP. The embedded page distinguishes USB hardware
visibility from MIDI detection and mapping activation. Detected FLX4 MIDI ports
use the Cranium mapping automatically. Enable/disable controls stay in the same
window; there are no desktop help links or native preference dialogs here.
If the USB status reports no FLX4, check the computer/phone USB-C port and a
known working A-to-C **data** cable. Power alone does not confirm USB data.

MENU → AUDIO OUTPUT SETUP selects devices and stereo channel pairs for master
and headphones. For FLX4 use master 1–2 and headphones 3–4. Save and refresh are
disabled during playback; failed setup attempts restore the previous routing.
Existing inputs and advanced outputs are preserved and overlapping routes are
rejected. Unavailable devices are reported on the page.

During installation, read-only USB/audio evidence is written to `CNUPDATE/diag.json`
so a later SD transfer can distinguish USB enumeration, MIDI exposure and device
permissions. This update does not establish the cause of a physical controller
connection failure or claim that an unknown cable carries data.

## Settings refinements

In normal performance mode, turn the FLX4's browse encoder clockwise to zoom
both central waveforms in one level per notch, or counterclockwise to zoom out.
Pressing it still opens the browser, and turning it inside the browser still
selects entries. INFO, shortcut and explicit grid-edit modes retain their
existing encoder actions. Pinch gestures remain available.

The FLX4 BEAT FX channel switch now assigns unit 1 exclusively to deck 1,
deck 2, or the master bus for 1&2. The CH SELECT readout shows 1, 2 or MASTER
from the real routing controls. Changing the switch preserves the chosen
effect, wet level and FX on/off state. The update refreshes both saved FLX4
scripts with backups so existing profiles receive the changes.

FX SELECT now advances through the eight Beat FX shown in the on-screen list;
SHIFT+FX SELECT moves backward, with wraparound. Every click is a new action,
and hardware follows the actual loaded effect even after a touchscreen choice.
ON/OFF operates that displayed effect and its processing chain. BEAT left/right
step its timing/parameter. The selected audio target and wet level are preserved
when changing effects. The physical CFX knobs remain separate per-deck Quick
Effect controls; their presets have not been changed by this update.

MENU → AUDIO OUTPUT SETUP now includes Play/Pause buttons for both loaded decks,
so audio can be tested without a controller. Select master/headphone routing,
save while stopped, then start a loaded deck. Stop it again before changing
routing. This does not change the performance page layout.

Refresh Devices runs an independent scan with a visible progress bar and a
finished, failed or timed-out message. You can navigate while it checks. Your
live output is not closed by Refresh. Save and Refresh remain disabled while
a track plays. Check Connection ends with a result after a short check.

SEARCH switches completely away from MENU to its track results and keyboard.
Native waveform and page backing is black during performance/browser changes.


## Session played-track tags

After a main deck plays with its channel volume above zero, its browser track
stays green for this application session. There is no one-minute wait for the
color tag. Loading, previewing, or playing with the channel fader shut does not
leave a retained tag. Current playback keeps the existing bright green color.

MENU → BROWSER has PLAYED TRACK COLOR (ON/OFF) and RESET PLAYED TAGS. OFF hides
retained coloring while tracking continues. Reset clears tags without deleting
listening history and waits for a fresh play/fader opening before re-tagging a
passage already on air. Restarting clears the tags automatically; the ON/OFF
preference is saved. See docs/PLAYED-TRACK-TAGS.md in the root checkout.


## Harmonic key browsing

BROWSE → KEY highlights the reference deck's key and compatible keys in green.
The header names the reference deck/key. Touch a key, then choose exact, relative,
neighboring or all-related keys (1 / 2 / 4 / 6 keys); the resulting list contains
all tracks in that range, without a BPM restriction. The right-hand range
preview is also directly touchable. Key results show KEY in the former GENRE
column, with compatible key cells green independently of played-title tags.

The FLX4 encoder/press and BACK work through the same hierarchy. Re-tapping the
KEY category opens the key list with touch. A master change updates highlights
without moving selection or replacing your open result list. See
docs/KEY-BROWSING.md in the root checkout for reference selection and validation.
