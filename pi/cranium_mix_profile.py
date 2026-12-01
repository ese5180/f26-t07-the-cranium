#!/usr/bin/env python3
"""Set up CRANIUM Mix's profile (MIXXX_DIR, ~/.cranium-nauticmixxx) for the Pi wired to the board.

    python3 pi/cranium_mix_profile.py PROFILE APP          (bin/cranium-install runs it)

APP is CRANIUM Mix's install (/opt/cranium/nauticmixxx). A profile with no mixxx.cfg yet is seeded first by the
app's own launcher code (libexec/nauticmixxx/launch.py, seed_profile), as its first start would. Then, as
CRANIUM Mix's Pi installer (cranium/pi/installer.py) does: the FLX4 mapping on the DDJ-FLX4 port, full screen, no
menu-bar prompt, no update checks; and for Cranium, the Cranium Metrics mapping on Midi Through Port-0, which the
collector reads (pi/README.md). Other settings, the audio set-up among them, are kept. Run it with the app closed.
"""
import importlib.util
import os
import sys
import tempfile


def set_setting(text, section, key, value):
    """KEY VALUE in [SECTION] of a mixxx.cfg, replacing KEY's line there or adding it (and the section)."""
    head = f"[{section}]"
    lines = text.splitlines()
    if head not in (line.strip() for line in lines):
        return text.rstrip("\n") + f"\n\n{head}\n{key} {value}\n"
    out, inside, done = [], False, False
    for line in lines:
        if line.startswith("["):
            if inside and not done:
                at = len(out)
                while at > 0 and not out[at - 1].strip():
                    at -= 1                     # before the section's trailing blank lines
                out.insert(at, f"{key} {value}")
                done = True
            inside = line.strip() == head
        elif inside and line.split(None, 1)[:1] == [key]:
            line, done = f"{key} {value}", True
        out.append(line)
    if inside and not done:
        out.append(f"{key} {value}")
    return "\n".join(out) + "\n"


def settings(profile):
    controllers = os.path.join(profile, "controllers")
    return [
        ("ControllerPreset", "DDJ-FLX4", os.path.join(controllers, "Pioneer-DDJ-FLX4-RX3.midi.xml")),
        ("Controller", "DDJ-FLX4", "1"),
        ("ControllerPreset", "Midi_Through_Port-0", os.path.join(controllers, "Cranium-Metrics.midi.xml")),
        ("Controller", "Midi_Through_Port-0", "1"),
        ("Config", "StartInFullscreen", "1"),
        ("Config", "show_menubar_hint", "0"),
        ("Config", "ScaleFactor", "1"),
        ("Config", "ScaleFactorAuto", "0"),
        ("NauticUpdates", "CheckOnStartup", "0"),
        ("NauticUpdates", "AutomaticallyDownload", "0"),
    ]


def seed(app, profile):
    spec = importlib.util.spec_from_file_location("nautic_launch", os.path.join(app, "libexec/nauticmixxx/launch.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    from pathlib import Path
    module.seed_profile(Path(app) / "share/mixxx", Path(profile))


def main(argv):
    if len(argv) != 2:
        sys.exit(__doc__.split("\n\n")[1])
    profile, app = (os.path.abspath(os.path.expanduser(a)) for a in argv)
    config = os.path.join(profile, "mixxx.cfg")
    seeded = not os.path.exists(config)
    if seeded:
        seed(app, profile)
    with open(config, encoding="utf-8") as f:
        text = f.read()
    for section, key, value in settings(profile):
        text = set_setting(text, section, key, value)
    fd, tmp = tempfile.mkstemp(dir=profile)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, config)
    print(f"CRANIUM Mix profile {profile}: " + ("seeded, " if seeded else "") +
          "FLX4 on DDJ-FLX4, Cranium Metrics on Midi Through, full screen")


if __name__ == "__main__":
    main(sys.argv[1:])
