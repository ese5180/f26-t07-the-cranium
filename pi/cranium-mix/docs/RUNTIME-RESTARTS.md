# Runtime restart investigation — November 29, 2026

The Pi reports successful installation of local revision `f6a0eda`. The user
then observed the CRANIUM startup/loading screen return after searching,
loading and starting a second track. It happened again while idle, possibly
with both decks stopped. FLX4 lights reset. Audio was disconnected, so audio
continuity is unknown. The power supply was the one supplied with the Pi.

The launcher reopens the app after an exit. A loading screen and controller
reset therefore do not distinguish app failure from a complete Pi reboot.
The current launcher log lacks a clear child exit-code/signal record. The
earlier installation diagnostic predates these failures and is not evidence
of their cause. Software tests of the preceding update did not establish
long-running physical Pi/FLX4 stability.

The user unplugged power before moving the SD to the Mac. The reports of
spontaneous restart precede that action. No causal claim about the unplug is
made, and no filesystem repair is authorized as part of log collection.

macOS permits access to the FAT boot partition but blocks raw reads of the
Linux partition, including the administrator helper. The fallback is a one-time
diagnostic boot: restore the original normal boot command first, run
`tools/collect-pi-runtime.py` on the Pi, copy bounded app logs, saved performance
captures, previous/current journals and coredump metadata to `CNDIAG`, then
automatically reboot normally. Application binaries, profiles, music USBs,
display configuration and audio settings are preserved. Private staging
evidence and device identities remain outside Git. The copied journals and system logs can
include the Pi's network names and addresses, so the `CNDIAG` output is kept
out of Git and is not posted.

The collector records unavailable commands and missing/truncated logs without
aborting the other checks. It uses a new output directory, skips source-file
symlinks and retains only bounded file tails. It does not replay the filesystem
journal, repair the card or collect music. Host tests verify source preservation,
tail bounds, no overwrite of prior evidence, and unavailable/timeout handling.

## Evidence returned and corrective change

The diagnostic boot completed with exit 0, restored normal boot arguments and
returned the logs on the SD. The application log contains `terminate called
after throwing an instance of 'QUnhandledException'`, followed by a fresh
application launch. This confirms at least one application failure/relaunch;
the exact throwing worker and original exception text were not retained.

Several custom waveform, local-history, settings and export-write completion
callbacks read QtConcurrent results without catching worker exceptions. Those
results now pass through `util/craniumfuture.h`, which handles thrown/cancelled
or missing results and logs the task name and nested exception reason. Failed
previews become empty cached previews until the view resets, preventing paint
events from resubmitting a failing job continuously. History and explicit save
operations retain their error reporting and release their busy state.

The launcher now flushes startup records before spawning the app and records
each child's PID, exit code/signal and time before recovery. This makes a later
incident distinguishable from an ordinary startup. The collector uses small
reads for procfs/sysfs; requesting a multi-megabyte buffer for short sysctl
values had produced misleading allocation errors in the diagnostic boot.

The first longer GUI test reproduced a `std::bad_alloc` in automatic local
history saving; the new exception handler kept the app running. This exposed
the path lifetime bug: `auto` stored a deferred `QStringBuilder` expression
referencing the temporary result of `QStandardPaths::writableLocation()`. A
worker captured that expression after its operand had been destroyed. The
Release build enables `QT_USE_QSTRINGBUILDER`. This was an invalid reference,
not evidence that the Pi needs more RAM.

History saving now constructs an owning `QString` with `QDir::filePath()`
before queueing the worker, and captures its data by value through
`saveLocalHistoryAsync()`. A new queued-worker test holds the pool busy until
the caller returns and mutates its originals, then verifies the correct path,
session and track are written. The final GUI soak also checks that actual
automatic history JSON is saved, rather than only that exceptions are contained.

Four native tests use real Qt futures, including a failure delivered through a
finished callback, unknown worker exceptions, empty successful results and
cancelled/unfinished results. All pass in ARM64 Bookworm. These fixes contain
the observed exception class; they do not identify every possible native crash,
prove long-running physical stability or rule out other faults.

**Status: confirmed failure paths corrected in the new local build; revised
physical Pi/FLX4 validation pending.** GitHub remains unchanged.
