import sqlite3
import unittest
from datetime import datetime, timedelta

from sahi_alert import IST, candles_by_day, remember_signal, signals


class SahiAlerts(unittest.TestCase):
    def setUp(self):
        self.opening = datetime(2026, 12, 3, 9, 15, tzinfo=IST)
        self.history = [{i: (10000, 10010) for i in range(375)} for _ in range(14)]
        self.today = {i: (10000, 10010) for i in range(45)}
        self.today[14] = (10000, 10100)
        self.today[44] = (10000, 9900)

    def test_first_entry_and_later_reversal_without_stale_entry(self):
        out = list(signals(self.history, self.today, self.opening, self.opening + timedelta(minutes=15)))
        self.assertEqual(out[0][1:], ("long", "entry", 101))
        out = list(signals(self.history, self.today, self.opening, self.opening + timedelta(minutes=45)))
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0][1:], ("short", "reversal", 99))

    def test_gap_and_expired_window(self):
        del self.today[20]
        self.assertEqual(list(signals(self.history, self.today, self.opening,
                                      self.opening + timedelta(minutes=45))), [])
        self.assertEqual(list(signals(self.history, self.today, self.opening,
                                      self.opening + timedelta(minutes=16, seconds=30))), [])

    def test_current_candle_ignored(self):
        timestamp = int(self.opening.timestamp() * 1000)
        rows = [[timestamp, 10000, 10001, 9999, 10000, 0],
                [timestamp + 60000, 10000, 10001, 9999, 10000, 0]]
        self.assertEqual(list(candles_by_day(rows, self.opening + timedelta(minutes=1))[self.opening.date()]), [0])

    def test_repeated_polls_store_one_alert(self):
        with sqlite3.connect(":memory:") as db:
            db.execute("CREATE TABLE alerts (signal TEXT PRIMARY KEY)")
            self.assertTrue(remember_signal(db, self.opening))
            self.assertFalse(remember_signal(db, self.opening))
