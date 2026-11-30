#!/usr/bin/env python3
"""Tests for Mixxx play fields sent through the Pi's np message."""
import os
import sys
import unittest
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
