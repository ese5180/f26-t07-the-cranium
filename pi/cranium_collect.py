#!/usr/bin/env python3
"""Cranium step 1: collect Mixxx metrics and turn them into JSON.

Reads (in Mixxx's settings folder, ~/.cranium-nauticmixxx unless --mixxx-dir says otherwise)
  mixxx.log        CRANIUM_METRICS lines written by the Cranium Metrics mapping (1/s), and the file
                   each deck loads
  mixxxdb.sqlite   Mixxx play history (title/artist of each new track)
  the track file   its tags, for a track that is not in Mixxx's library (a USB stick's, from SOURCE)

Writes (default folder ~/.cranium/, change with --out-dir)
  latest.json      snapshot, rewritten every heartbeat: health + now playing + raw metrics
  messages.jsonl   one JSON message per line, appended: every "np" and "hb"
  ...and prints every message to the terminal.

Messages (integers only; keys ending in 10 are tenths, e.g. bpm10=1240 -> 124.0 BPM):
  {"t":"np","ti":"Title","ar":"Artist","ge":"House","bpm10":1240,"dur":312}
      when a new track becomes the main track. Mixxx does not log a track again that was played
      within its last 6 history entries, so replaying one of those gives no "np".
      Mixxx's history holds only tracks in its library. A track loaded from a USB stick through
      SOURCE (on screen or from the FLX4) is not, so its "np" comes from the log instead: once a
      deck has played a file it loaded for two metrics lines in a row (a tap of CUE is not a
      play), with the file's tags (or the stick's Contents/Artist/Album/ folders) and the deck's
      BPM. The Cranium Metrics mapping's CRANIUM_LOADED line says which deck loaded; with an
      older mapping that lacks it, the reader thread's number stands in for the deck.
  {"t":"hb","up":600,"mx":1,"pl":1,"bpm10":1240,"cpu10":24,"cpux10":31,"lat10":213,
   "xr":0,"xrd":0,"tp":7,"min10":315}
      every --heartbeat seconds (default 10):
      up  uptime of this script (s)      mx  1 if Mixxx metrics are arriving
      pl  decks playing                  bpm10  first playing deck's BPM x10
      cpu10/cpux10  engine load % x10, now / max since last hb
      lat10  output latency ms x10       xr/xrd  overloads this Mixxx session / new since last hb
                                         (Mixxx counts at most one overload per 500 ms)
      tp  tracks played since start      min10  minutes with any deck playing x10

These are the same messages the later steps send to the nRF.

Usage:
  python3 cranium_collect.py                 # run until Ctrl+C
  python3 cranium_collect.py --heartbeat 2   # faster updates while testing
  python3 cranium_collect.py --mixxx-dir DIR # Mixxx started with --settings-path DIR
Standard library only; mutagen, when installed (Raspberry Pi OS has it), reads the tags of USB tracks.
"""
import argparse
import datetime
import json
import os
import re
import sqlite3
import time

import cranium_mixxxdb

HOME = os.path.expanduser("~")
METRICS_RE = re.compile(r"CRANIUM_METRICS (\{.*\})\s*$")
# A deck's reader opening its track. Reader threads are numbered in the order they start, which
# is not always the deck order. (Analysis opens files too, from AnalyzerThread: not a deck.)
LOADED_RE = re.compile(r'\[CachingReaderWorker (\d+)\] SoundSourceProxy - .*created a SoundSource for file "(.*)" of type')
# The Cranium Metrics mapping's line when a deck has loaded a track: which deck, and how long.
DECK_LOADED_RE = re.compile(r"CRANIUM_LOADED (\{.*\})\s*$")
STARTUP_LOG_BYTES = 8 * 1024 * 1024  # how much of an existing log is read at startup for loaded decks
TRACK_NUMBER_RE = re.compile(r"^\d{1,3}[ ._-]+")
TEXT_MAX = 40
KEY_MAX = 12
NP_MAX_BYTES = 255  # the board forwards a play only if its whole np fits PI_LINK_PLAY_NP_MAX
LATE_S = 3          # a metrics line written this many seconds after its "t": Mixxx is not flushing its log
HEARTBEAT_MIN = 1.0


class LogTail:
    """Follows mixxx.log like `tail -F`: waits for it to exist, and keeps going
    when Mixxx replaces it on restart.

    A log that is there at startup is read from where it ends then, as its lines are old.
    A log that appears later (Mixxx's first start, or a rotation) is read from its start."""

    def __init__(self, path):
        self.path, self.f, self.inode, self.buf = path, None, None, ""
        # How many times a new log was opened after startup: each is a Mixxx that started.
        self.new_logs = 0
        self._open(at_end=True)

    def _open(self, at_end=False):
        try:
            f = open(self.path, "r", encoding="utf-8", errors="replace")
        except FileNotFoundError:
            return
        if at_end:
            f.seek(0, os.SEEK_END)
        self.f, self.inode, self.buf = f, os.fstat(f.fileno()).st_ino, ""

    def lines(self):
        if self.f is None:
            self._open()
            if self.f is None:
                return []
            self.new_logs += 1
        try:
            st = os.stat(self.path)
            if st.st_ino != self.inode or st.st_size < self.f.tell():   # Mixxx restarted
                self.f.close()
                self.f = None
                self._open()
                if self.f is None:
                    return []
                self.new_logs += 1
        except FileNotFoundError:
            pass
        chunk = self.f.read()
        if not chunk:
            return []
        self.buf += chunk
        *out, self.buf = self.buf.split("\n")
        return out


def clip(s, maximum=TEXT_MAX):
    s = (s or "").strip()
    return s if len(s) <= maximum else s[: maximum - 1] + "…"


def play_age_s(added, now=None):
    """Age of Mixxx's history time when it is readable; None when its clock was not recorded."""
    if not added:
        return None
    try:
        added_at = added if isinstance(added, datetime.datetime) else datetime.datetime.fromisoformat(str(added))
        if added_at.tzinfo is None:  # SQLite CURRENT_TIMESTAMP: UTC with no offset
            added_at = added_at.replace(tzinfo=datetime.timezone.utc)
        elapsed = (time.time() if now is None else now) - added_at.timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return None
    return max(0, int(elapsed))


def np_fields(play, now=None):
    """The collector's now-playing fields; ageS preserves Mixxx's time through the SPI backlog."""
    fields = {
        "ti": clip(cranium_mixxxdb.title_of(play)) or "Untitled",
        "ar": clip(play.artist) or "Unknown artist",
        "ge": clip(play.genre),
        "bpm10": x10(play.bpm),
        "dur": int(play.duration or 0),
        "ky": clip(play.key, KEY_MAX),
    }
    age = play_age_s(play.added, now)
    if age is not None:
        fields["ageS"] = age
    return fit_np(fields)


def np_bytes(fields):
    """The np's size as emit() writes it: compact JSON in UTF-8."""
    return len(json.dumps({"t": "np", **fields}, ensure_ascii=False, separators=(",", ":")).encode())


def fit_np(fields):
    """Shorten the genre, then the artist, then the title until the np fits the board's NP_MAX_BYTES,
    so a play with long or accented texts is sent shortened rather than skipped by the board."""
    for name in ("ge", "ar", "ti"):
        while np_bytes(fields) > NP_MAX_BYTES and len(fields[name]) > 1:
            fields[name] = fields[name].rstrip("…")[:-1] + "…"
    return fields


class DeckLoads:
    """Which file each deck has loaded, from mixxx.log, and when a deck starts playing one."""

    PLAYING_REPORTS = 2     # metrics lines in a row a deck must be playing: a tap of CUE is not a play
    FALLBACK_REPORTS = 2    # metrics lines after a file with no CRANIUM_LOADED: an older mapping
    PENDING_REPORTS = 30    # a file no deck claimed is dropped after this many metrics lines

    def __init__(self, tags=None):
        self.pending = []       # [reader number, file, metrics lines since]
        self.decks = {}         # deck -> {"path", "sent", "streak"}
        self.deck_events = False
        self.tags = tags or file_tags

    def line(self, line):
        """Takes a load line; True when it was one."""
        m = LOADED_RE.search(line)
        if m:
            self.pending.append([int(m.group(1)), m.group(2), 0])
            return True
        m = DECK_LOADED_RE.search(line)
        if m:
            try:
                event = json.loads(m.group(1))
                deck = int(event["deck"])
            except (ValueError, KeyError, TypeError):
                return True
            self.deck_events = True
            path = self.claim(event.get("duration"))
            if path is not None:
                self.decks[deck] = {"path": path, "sent": False, "streak": 0}
            return True
        return False

    def claim(self, duration):
        """The file a deck just loaded: the only one waiting, or the one whose length matches."""
        if not self.pending:
            return None
        pick = self.pending[0]
        if len(self.pending) > 1:
            try:
                want = float(duration or 0)
            except (TypeError, ValueError):
                want = 0
            if want > 0:
                def gap(entry):
                    have = self.tags(entry[1]).get("duration") or 0
                    return abs(have - want) if have else float("inf")
                best = min(self.pending, key=gap)
                if gap(best) < 2:
                    pick = best
        self.pending.remove(pick)
        return pick[1]

    def tick(self, metrics):
        """One metrics line: the plays to send now, as (file, deck's BPM)."""
        for entry in list(self.pending):
            entry[2] += 1
            if entry[2] >= self.FALLBACK_REPORTS and not self.deck_events:
                self.pending.remove(entry)
                self.decks[entry[0]] = {"path": entry[1], "sent": False, "streak": 0}
            elif entry[2] >= self.PENDING_REPORTS:
                self.pending.remove(entry)
        plays = []
        for deck in metrics.get("decks") or []:
            try:
                state = self.decks.get(int(deck.get("deck")))
            except (TypeError, ValueError):
                continue
            if state is None:
                continue
            state["streak"] = state["streak"] + 1 if deck.get("playing") else 0
            if state["streak"] >= self.PLAYING_REPORTS and not state["sent"]:
                state["sent"] = True
                plays.append((state["path"], deck.get("bpm")))
        return plays

    def replay(self, path):
        """Reads the end of an existing log: what each deck has loaded already, none of it sent.
        A collector restarted while a USB track plays then sends that track."""
        try:
            with open(path, "rb") as f:
                f.seek(0, os.SEEK_END)
                f.seek(max(0, f.tell() - STARTUP_LOG_BYTES))
                text = f.read().decode("utf-8", errors="replace")
        except OSError:
            return
        for line in text.split("\n"):
            if self.line(line):
                continue
            m = METRICS_RE.search(line)
            if m:
                self.age_pending()
        for entry in self.pending:      # loaded just before startup: let the next lines claim them
            entry[2] = 0
        for state in self.decks.values():
            state["sent"], state["streak"] = False, 0

    def age_pending(self):
        """tick() without decks, for lines read at startup."""
        self.tick({"decks": []})


def file_tags(path):
    """{title, artist, genre, key, duration} from the file's tags; empty where unreadable."""
    try:
        import mutagen
    except ImportError:
        return {}
    try:
        f = mutagen.File(path, easy=True)
    except Exception:       # any file mutagen cannot parse: fall back to the path
        return {}
    if f is None:
        return {}
    def first(name):
        try:
            values = f.get(name) or []
        except Exception:
            return ""
        return str(values[0]).strip() if values else ""
    tags = {"title": first("title"), "artist": first("artist"), "genre": first("genre"),
            "key": first("initialkey") if "initialkey" in getattr(f, "valid_keys", {}) else ""}
    length = getattr(getattr(f, "info", None), "length", 0) or 0
    tags["duration"] = int(round(length))
    return tags


def path_tags(path):
    """Title from the file name less its track number; artist from a Rekordbox export's
    Contents/Artist/Album/Track layout."""
    title = TRACK_NUMBER_RE.sub("", os.path.splitext(os.path.basename(path))[0]).strip()
    parts = path.replace("\\", "/").split("/")
    artist = ""
    if "Contents" in parts:
        rest = parts[parts.index("Contents") + 1:]
        if len(rest) >= 3:
            artist = rest[0]
    return {"title": title, "artist": artist}


def file_np_fields(path, bpm, tags=None):
    """The np of a track the log says a deck loaded and started; no ageS, as it is sent as it starts."""
    tags = file_tags(path) if tags is None else tags
    guess = path_tags(path)
    fields = {
        "ti": clip(tags.get("title") or guess["title"]) or "Untitled",
        "ar": clip(tags.get("artist") or guess["artist"]) or "Unknown artist",
        "ge": clip(tags.get("genre")),
        "bpm10": x10(bpm),
        "dur": int(tags.get("duration") or 0),
        "ky": clip(tags.get("key"), KEY_MAX),
    }
    return fit_np(fields)


def x10(value):
    try:
        return int(round(float(value or 0) * 10))
    except (TypeError, ValueError):
        return 0


class Collector:
    def __init__(self, args):
        self.args = args
        self.tail = LogTail(args.log)
        self.started = time.monotonic()
        self.latest, self.latest_at = None, 0.0
        self.cpu_max = 0.0
        self.xruns_at_last_hb = None    # Mixxx's overload count at the last live heartbeat
        self.new_logs_seen = 0
        self.tracks_played = 0
        self.play_seconds = 0.0
        self.history_read = False       # the history there was at startup has been seen
        self.last_np = None             # (row id, track id, time added) of the newest history row
        self.now_playing = None
        self.loads = DeckLoads()        # the file each deck loaded, for tracks not in the library
        self.loads.replay(args.log)
        self.last_hb = None
        self.log_lag = None             # seconds between the newest metrics line's "t" and reading it
        self.late_warned = False
        os.makedirs(args.out_dir, exist_ok=True)
        self.jsonl = os.path.join(args.out_dir, "messages.jsonl")
        self.jsonl_max = int(args.messages_max_mb * 1024 * 1024)
        self.jsonl_f = None
        self.snapshot = os.path.join(args.out_dir, "latest.json")

    # ---- inputs
    def read_metrics(self):
        lines = self.tail.lines()
        if self.tail.new_logs != self.new_logs_seen:
            # Mixxx started again, with a new log: its overload count starts again at 0.
            self.new_logs_seen = self.tail.new_logs
            self.xruns_at_last_hb = 0
        for line in lines:
            if self.loads.line(line):
                continue
            m = METRICS_RE.search(line)
            if not m:
                continue
            try:
                metrics = json.loads(m.group(1))
            except ValueError:
                continue
            now = time.monotonic()
            if self.latest and any(d.get("playing") for d in self.latest.get("decks", [])):
                self.play_seconds += min(now - self.latest_at, 2.0)
            if self.latest and (metrics.get("xruns") or 0) < (self.latest.get("xruns") or 0):
                self.xruns_at_last_hb = 0           # counter reset: Mixxx restarted
            self.latest, self.latest_at = metrics, now
            self.cpu_max = max(self.cpu_max, float(metrics.get("latency_usage_pct") or 0))
            self.check_lag(metrics)
            self.check_loaded_plays(metrics)

    def check_loaded_plays(self, metrics):
        """A play for each deck that plays a file it loaded, once per load, when the file is not in
        Mixxx's library: a library track reaches the history, and read_now_playing sends it."""
        for path, bpm in self.loads.tick(metrics):
            if self.in_library(path):
                continue
            self.tracks_played += 1
            self.now_playing = file_np_fields(path, bpm)
            self.emit({"t": "np", **self.now_playing})

    def in_library(self, path):
        """True when Mixxx's library has the file, so its history will hold the play."""
        if not os.path.exists(self.args.db):
            return False
        try:
            con = cranium_mixxxdb.connect(self.args.db, timeout=1)
            try:
                return con.execute("SELECT 1 FROM track_locations WHERE location = ? LIMIT 1",
                                   (path,)).fetchone() is not None
            finally:
                con.close()
        except sqlite3.Error:
            return False

    def check_lag(self, metrics):
        """Says once when lines arrive late. Mixxx started without --log-flush-level warning (from the
        desktop menu, say) writes them in bursts when its buffer fills, so mx flickers between 1 and 0."""
        try:
            self.log_lag = round(time.time() - float(metrics["t"]) / 1000, 1)
        except (KeyError, TypeError, ValueError):
            self.log_lag = None
            return
        if self.log_lag > LATE_S and not self.late_warned:
            self.late_warned = True
            print(f"# metrics lines arrive {self.log_lag:.0f} s late: Mixxx is not flushing its log. "
                  "Start it with pi/bin/cranium-mixxx, or run pi/bin/cranium-install to make the "
                  "desktop menu do that.", flush=True)
        elif self.log_lag < 1:
            self.late_warned = False

    def read_now_playing(self):
        if not os.path.exists(self.args.db):
            self.history_read = True    # no database yet, so no old history: every row will be new
            return
        try:
            con = cranium_mixxxdb.connect(self.args.db, timeout=1)
            try:
                play = cranium_mixxxdb.newest_play(con)
            finally:
                con.close()
        except sqlite3.Error as e:
            print(f"(database busy: {e})", flush=True)
            return
        current = (play.id, play.track_id, play.added) if play else None
        last, self.last_np = self.last_np, current
        if not self.history_read:                   # first look: don't re-announce old history
            self.history_read = True
            return
        # A new play is a row newer than the last one seen. PlaylistTracks.id has no
        # AUTOINCREMENT, so after the newest row is deleted the next play reuses its id: the
        # same id with another track or time is new too. A smaller id is an older row, shown
        # because newer ones were deleted (Mixxx's history cleanup, or by hand): not a new play.
        if current is None or current == last:
            return
        if last is not None and current[0] < last[0]:
            return
        self.tracks_played += 1
        self.now_playing = np_fields(play)
        self.emit({"t": "np", **self.now_playing})

    # ---- outputs
    def heartbeat(self):
        now = time.monotonic()
        alive = self.latest is not None and now - self.latest_at < 5
        m = self.latest or {}
        playing = [d for d in m.get("decks", []) if d.get("playing")] if alive else []
        xr = int(m.get("xruns") or 0) if alive else 0
        # Overloads since the last live heartbeat. While Mixxx is quiet nothing is counted, and the
        # count to compare with is kept: only a new Mixxx (read_metrics) starts it again at 0.
        base = self.xruns_at_last_hb if self.xruns_at_last_hb is not None else xr
        hb = {"t": "hb", "up": int(now - self.started), "mx": int(alive), "pl": len(playing),
              "bpm10": x10(playing[0].get("bpm")) if playing else 0,
              "cpu10": x10(m.get("latency_usage_pct")) if alive else 0,
              "cpux10": x10(self.cpu_max),
              "lat10": x10(m.get("output_latency_ms")) if alive else 0,
              "xr": xr, "xrd": max(0, xr - base) if alive else 0, "tp": self.tracks_played,
              "min10": x10(self.play_seconds / 60)}
        if alive:
            self.xruns_at_last_hb = xr
        self.cpu_max = float(m.get("latency_usage_pct") or 0) if alive else 0.0
        self.last_hb = hb
        self.emit(hb)
        self.write_snapshot(alive)

    def emit(self, msg):
        line = json.dumps(msg, ensure_ascii=False, separators=(",", ":"))
        print(line, flush=True)
        if self.jsonl_f is None:
            self.jsonl_f = open(self.jsonl, "a", encoding="utf-8", buffering=1)
        self.jsonl_f.write(line + "\n")
        if self.jsonl_f.tell() >= self.jsonl_max:
            # On an SD card it must not grow for ever: the one before is replaced.
            self.jsonl_f.close()
            os.replace(self.jsonl, self.jsonl + ".1")
            self.jsonl_f = None

    def close(self):
        if self.jsonl_f is not None:
            self.jsonl_f.close()
            self.jsonl_f = None

    def write_snapshot(self, alive):
        snap = {"time": time.strftime("%Y-%m-%d %H:%M:%S"), "mixxx_metrics_live": alive,
                "heartbeat": self.last_hb, "now_playing": self.now_playing,
                "log_lag_s": self.log_lag if alive else None,
                "raw_metrics": self.latest if alive else None}
        tmp = self.snapshot + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(snap, f, indent=2, ensure_ascii=False)
        os.replace(tmp, self.snapshot)              # readers never see a half-written file

    def run(self):
        print(f"# reading {self.args.log} and {self.args.db}", flush=True)
        print(f"# writing {self.snapshot} and {self.jsonl}  (Ctrl+C to stop)", flush=True)
        next_db = next_hb = time.monotonic()
        while True:
            self.read_metrics()
            now = time.monotonic()
            if now >= next_db:
                self.read_now_playing()
                next_db = now + 2
            if now >= next_hb:
                self.heartbeat()
                next_hb = now + self.args.heartbeat
            time.sleep(0.2)


def heartbeat_seconds(text):
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a number of seconds: {text!r}")
    if not value >= HEARTBEAT_MIN:      # also refuses nan
        raise argparse.ArgumentTypeError(f"{text} s: at least {HEARTBEAT_MIN:g}")
    return value


def positive_mb(text):
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a size in MB: {text!r}")
    if not value > 0:
        raise argparse.ArgumentTypeError(f"{text} MB: more than 0")
    return value


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mixxx-dir", default=os.path.join(HOME, ".cranium-nauticmixxx"),
                    help="Mixxx's settings folder, as given to Mixxx's --settings-path "
                         "(default ~/.cranium-nauticmixxx, CRANIUM Mix's profile)")
    ap.add_argument("--log", help="Mixxx's log (default MIXXX_DIR/mixxx.log)")
    ap.add_argument("--db", help="Mixxx's database (default MIXXX_DIR/mixxxdb.sqlite)")
    ap.add_argument("--out-dir", default=os.path.join(HOME, ".cranium"))
    ap.add_argument("--heartbeat", type=heartbeat_seconds, default=10.0,
                    help=f"seconds between hb messages, at least {HEARTBEAT_MIN:g} (default 10)")
    ap.add_argument("--messages-max-mb", type=positive_mb, default=10.0,
                    help="messages.jsonl is moved to messages.jsonl.1 at this size (default 10)")
    args = ap.parse_args(argv)
    args.mixxx_dir = os.path.expanduser(args.mixxx_dir)
    args.log = args.log or os.path.join(args.mixxx_dir, "mixxx.log")
    args.db = args.db or os.path.join(args.mixxx_dir, "mixxxdb.sqlite")
    return args


def main():
    collector = Collector(parse_args())
    try:
        collector.run()
    except KeyboardInterrupt:
        pass
    finally:
        collector.close()


if __name__ == "__main__":
    main()
