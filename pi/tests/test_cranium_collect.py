#!/usr/bin/env python3
"""Tests for Mixxx play fields sent through the Pi's np message."""
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest import mock
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import cranium_collect as collect  # noqa: E402


EPOCH = 1_795_953_600


def play(**overrides):
    fields = {
        "title": "Strobe",
        "filename": "Strobe.ogg",
        "artist": "deadmau5",
        "genre": "House",
        "bpm": 128.0,
        "duration": 600,
        "key": "8A",
        "added": "2026-11-29T12:00:00+00:00",
    }
    fields.update(overrides)
    return SimpleNamespace(**fields)


class PlayMessageTest(unittest.TestCase):
    def test_now_playing_has_the_key_and_age_from_mixxx_history(self):
        fields = collect.np_fields(play(), now=EPOCH + 60)
        self.assertEqual(fields, {
            "ti": "Strobe", "ar": "deadmau5", "ge": "House", "bpm10": 1280,
            "dur": 600, "ky": "8A", "ageS": 60,
        })

    def test_unavailable_key_is_empty_and_unreadable_history_time_is_omitted(self):
        fields = collect.np_fields(play(key=None, added="not a timestamp"), now=EPOCH)
        self.assertEqual(fields["ky"], "")
        self.assertNotIn("ageS", fields)

    def test_mixxx_history_time_without_an_offset_is_utc(self):
        # SQLite's CURRENT_TIMESTAMP, as Mixxx stores pl_datetime_added: UTC, no offset.
        aware = collect.play_age_s("2026-11-29T12:00:00+00:00", now=EPOCH + 90)
        self.assertEqual(collect.play_age_s("2026-11-29 12:00:00", now=EPOCH + 90), aware)
        self.assertEqual(aware, 90)

    def test_a_long_accented_play_is_shortened_to_fit_the_board(self):
        long = play(title="é" * 60, artist="ü" * 60, genre="ö" * 60, key="Abm" * 5)
        fields = collect.np_fields(long, now=EPOCH + 3)
        self.assertLessEqual(collect.np_bytes(fields), collect.NP_MAX_BYTES)
        self.assertEqual(fields["ageS"], 3)
        self.assertTrue(fields["ti"].startswith("é"))
        self.assertTrue(fields["ti"].endswith("…"))

    def test_a_short_play_is_left_as_it_is(self):
        fields = collect.np_fields(play(), now=EPOCH + 60)
        self.assertEqual((fields["ti"], fields["ar"], fields["ge"]), ("Strobe", "deadmau5", "House"))

    def test_no_history_time_omits_age_and_future_time_clamps_to_zero(self):
        self.assertIsNone(collect.play_age_s(None, now=EPOCH))
        self.assertEqual(collect.play_age_s("2026-11-29T12:00:01+00:00", now=1_795_000_000), 0)

    def test_key_is_bounded_to_the_cloud_contract(self):
        fields = collect.np_fields(play(key="12345678901234567890"), now=EPOCH + 60)
        self.assertEqual(len(fields["ky"]), collect.KEY_MAX)
        self.assertTrue(fields["ky"].endswith("…"))


USB = "/media/cranium/06E2-47AD/Contents/Peggy Gou/(It Goes Like) Nanana [Edit]/01 (It Goes Like) Nanana - Edit.mp3"
USB2 = "/media/cranium/06E2-47AD/Contents/UnknownArtist/24 (Turn It Up) (+6)/24 (Turn It Up) (+6).mp3"
TAGS = {USB: {"title": "(It Goes Like) Nanana - Edit", "artist": "Peggy Gou", "genre": "House", "duration": 232},
        USB2: {"title": "24 (Turn It Up) (+6)", "artist": "UnknownArtist", "genre": "Dance", "duration": 180}}


def load_line(path, reader=1):
    return (f'17:10:19.113 Debug [CachingReaderWorker {reader}] SoundSourceProxy - SoundSourceProvider "MAD: MPEG '
            f'Audio Decoder 0.15.1 (beta) NDEBUG FPM_DEFAULT" created a SoundSource for file "{path}" of type "mp3"')


def deck_loaded(deck, duration):
    return "17:10:19.200 Warning [Controller] CRANIUM_LOADED " + json.dumps(
        {"t": 0, "deck": deck, "duration": duration})


ANALYSIS_LINE = ('01:21:43.011 Debug [AnalyzerThread 0 #1] SoundSourceProxy - SoundSourceProvider "MAD" created a '
                 'SoundSource for file "/home/cranium/Downloads/08 Can I Live.mp3" of type "mp3"')


def metrics_line(*playing, bpm=130):
    decks = [{"deck": n, "loaded": 1, "playing": int(n in playing), "bpm": bpm} for n in (1, 2, 3, 4)]
    return "17:10:20.000 Warning [Controller] CRANIUM_METRICS " + json.dumps(
        {"t": time.time() * 1000, "latency_usage_pct": 8, "xruns": 0, "decks": decks})


class UsbTrackPlayTest(unittest.TestCase):
    """CRANIUM Mix's SOURCE loads a USB stick's track without adding it to the library, so Mixxx's
    history never holds it: the collector sends its play from the log."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.log = os.path.join(self.dir, "mixxx.log")
        open(self.log, "w").close()
        self.db = os.path.join(self.dir, "mixxxdb.sqlite")
        self.tags = dict(TAGS)
        patcher = mock.patch.object(collect, "file_tags", lambda path: self.tags.get(path, {}))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.c, self.sent = self.collector()

    def collector(self, out="out"):
        c = collect.Collector(collect.parse_args(["--mixxx-dir", self.dir, "--out-dir", os.path.join(self.dir, out)]))
        self.addCleanup(c.close)
        self.addCleanup(lambda: c.tail.f and c.tail.f.close())
        sent = []
        c.emit = sent.append
        return c, sent

    def write(self, *lines, c=None):
        with open(self.log, "a") as f:
            f.write("".join(line + "\n" for line in lines))
        (c or self.c).read_metrics()

    def titles(self, sent=None):
        return [m["ti"] for m in (self.sent if sent is None else sent) if m.get("t") == "np"]

    def test_a_usb_track_is_sent_once_when_its_deck_has_played_for_two_reports(self):
        self.write(load_line(USB), deck_loaded(1, 231.6), metrics_line())
        self.write(metrics_line(1))
        self.assertEqual(self.titles(), [])         # one report: could be a tap of CUE
        self.write(metrics_line(1), metrics_line(1), metrics_line(), metrics_line(1), metrics_line(1))
        self.assertEqual([m for m in self.sent if m["t"] == "np"], [
            {"t": "np", "ti": "(It Goes Like) Nanana - Edit", "ar": "Peggy Gou", "ge": "House",
             "bpm10": 1300, "dur": 232, "ky": ""}])
        self.assertEqual(self.c.tracks_played, 1)

    def test_a_tap_of_cue_is_not_a_play(self):
        self.write(load_line(USB), deck_loaded(1, 231.6), metrics_line(1), metrics_line(), metrics_line(1),
                   metrics_line())
        self.assertEqual(self.titles(), [])

    def test_the_deck_comes_from_the_mapping_not_the_reader_number(self):
        # Reader 1 serves deck 2 here: only deck 2 playing sends the track.
        self.write(load_line(USB, reader=1), deck_loaded(2, 231.6), metrics_line(1), metrics_line(1))
        self.assertEqual(self.titles(), [])
        self.write(metrics_line(2), metrics_line(2))
        self.assertEqual(self.titles(), ["(It Goes Like) Nanana - Edit"])

    def test_flx4_mix_alternating_decks_sends_each_track_as_it_starts(self):
        self.write(load_line(USB, 3), deck_loaded(1, 231.6), metrics_line(1), metrics_line(1))
        self.write(load_line(USB2, 4), deck_loaded(2, 180.0), metrics_line(1), metrics_line(1))
        self.assertEqual(self.titles(), ["(It Goes Like) Nanana - Edit"])     # deck 2 cued, not playing
        self.write(metrics_line(1, 2), metrics_line(1, 2), metrics_line(2))
        self.write(load_line(USB, 3), deck_loaded(1, 231.6), metrics_line(2), metrics_line(1, 2), metrics_line(1, 2))
        self.assertEqual(self.titles(), ["(It Goes Like) Nanana - Edit", "24 (Turn It Up) (+6)",
                                         "(It Goes Like) Nanana - Edit"])

    def test_two_decks_loaded_together_are_told_apart_by_length(self):
        self.write(load_line(USB, 1), load_line(USB2, 2), deck_loaded(2, 231.6), deck_loaded(1, 180.0))
        self.write(metrics_line(1), metrics_line(1))
        self.assertEqual(self.titles(), ["24 (Turn It Up) (+6)"])

    def test_reloading_the_same_track_sends_it_again(self):
        self.write(load_line(USB), deck_loaded(1, 231.6), metrics_line(1), metrics_line(1))
        self.write(load_line(USB), deck_loaded(1, 231.6), metrics_line(1), metrics_line(1))
        self.assertEqual(len(self.titles()), 2)

    def test_an_older_mapping_without_deck_loads_uses_the_reader_number(self):
        self.write(load_line(USB, reader=1), metrics_line(), metrics_line(), metrics_line(1), metrics_line(1))
        self.assertEqual(self.titles(), ["(It Goes Like) Nanana - Edit"])

    def test_untagged_track_takes_its_title_and_artist_from_the_stick_folders(self):
        self.tags = {}
        self.write(load_line(USB), deck_loaded(1, 0), metrics_line(1), metrics_line(1))
        play = [m for m in self.sent if m["t"] == "np"][0]
        self.assertEqual((play["ti"], play["ar"], play["dur"]), ("(It Goes Like) Nanana - Edit", "Peggy Gou", 0))

    def test_analysis_opening_a_file_is_not_a_deck_load(self):
        self.write(ANALYSIS_LINE, metrics_line(), metrics_line(), metrics_line(1, 2, 3, 4), metrics_line(1, 2, 3, 4))
        self.assertEqual(self.titles(), [])

    def test_a_library_track_is_left_to_the_history(self):
        con = sqlite3.connect(self.db)
        con.execute("CREATE TABLE track_locations (id INTEGER PRIMARY KEY, location TEXT)")
        con.execute("INSERT INTO track_locations (location) VALUES (?)", (USB,))
        con.commit()
        con.close()
        self.write(load_line(USB), deck_loaded(1, 231.6), metrics_line(1), metrics_line(1))
        self.assertEqual(self.titles(), [])

    def test_a_track_loaded_before_the_collector_started_is_sent_when_its_deck_plays(self):
        with open(self.log, "a") as f:
            f.write(load_line(USB, 1) + "\n" + deck_loaded(2, 231.6) + "\n" + metrics_line(2) + "\n")
        c, sent = self.collector("o2")
        self.write(metrics_line(2), metrics_line(2), c=c)
        self.assertEqual(self.titles(sent), ["(It Goes Like) Nanana - Edit"])

    def test_a_file_outside_a_rekordbox_export_has_no_artist_guess(self):
        self.assertEqual(collect.path_tags("/home/cranium/Downloads/08 Can I Live.mp3"),
                         {"title": "Can I Live", "artist": ""})

if __name__ == "__main__":
    unittest.main(verbosity=2)
