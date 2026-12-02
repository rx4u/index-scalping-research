"""Run a one-session, read-only Nifty paper alert on a Mac."""
import argparse
import math
import sqlite3
import sys
import subprocess
import time
from datetime import datetime, timedelta
from getpass import getpass
from pathlib import Path
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
CHECKS = range(15, 375, 30)
FRESH_SECONDS = 90


def candles_by_day(rows, now):
    days = {}
    for stamp, opening, high, low, close, *_ in rows:
        bar = datetime.fromtimestamp(stamp / 1000, IST)
        minute = bar.hour * 60 + bar.minute - 555
        if bar.second or bar.microsecond or not 0 <= minute < 375 or bar + timedelta(minutes=1) > now:
            continue
        if not all(math.isfinite(x) and x > 0 for x in (opening, high, low, close)):
            raise ValueError("Invalid candle price")
        if not low <= min(opening, close) <= max(opening, close) <= high:
            raise ValueError("Invalid candle range")
        day = days.setdefault(bar.date(), {})
        value = (opening, close)
        if minute in day and day[minute] != value:
            raise ValueError("Conflicting candle prices")
        day[minute] = value
    return days


def signals(history, today, opening, now):
    """Reconstruct paper position from the start of the session using completed bars."""
    if len(history) != 14:
        raise ValueError("Need 14 complete preceding sessions")
    if not today:
        return
    previous = history[-1][374][1]
    side = 0
    for minute in CHECKS:
        stamp = opening + timedelta(minutes=minute)
        if stamp > now or any(i not in today for i in range(minute)):
            break
        start = today[0][0]
        close = today[minute - 1][1]
        band = sum(abs(day[minute - 1][1] / day[0][0] - 1) for day in history) / 14
        direction = int(close > max(start, previous) * (1 + band)) - int(close < min(start, previous) * (1 - band))
        if direction and direction != side:
            event = "reversal" if side else "entry"
            side = direction
            if (now - stamp).total_seconds() < FRESH_SECONDS:
                yield stamp, "long" if side == 1 else "short", event, close / 100


def notify(message):
    print(message, flush=True)
    script = 'on run argv\n display notification (item 1 of argv) with title "Nifty paper alert"\nend run'
    try:
        subprocess.run(["/usr/bin/osascript", "-e", script, message], check=True, timeout=8)
    except (OSError, subprocess.SubprocessError):
        print("Mac notification unavailable. The alert is in this terminal.", flush=True)


def remember_signal(db, stamp):
    with db:
        saved = db.execute("INSERT OR IGNORE INTO alerts VALUES (?)", (stamp.isoformat(),))
    return bool(saved.rowcount)


def watch(api, db):
    now = datetime.now(IST)
    opening = now.replace(hour=9, minute=15, second=0, microsecond=0)
    closing = opening + timedelta(minutes=375)
    if now >= closing:
        print("The regular session has closed. Start again before 15:30 IST.")
        return
    ids = {row["id"] for row in api.get_instruments()
           if row["company_name"] == "Nifty 50" and row["segment"] == "NSE"}
    if len(ids) != 1:
        raise ValueError("Could not uniquely identify Nifty 50")
    nifty = ids.pop()
    before_open = int(opening.timestamp() * 1000) - 1
    start = int((opening - timedelta(days=35)).timestamp() * 1000)
    historical = api.get_candle_history(nifty, "1m", start, before_open)
    days = candles_by_day(historical, opening)
    history = [days[d] for d in sorted(days) if d < opening.date() and len(days[d]) == 375][-14:]
    if len(history) != 14:
        raise ValueError("Sahi returned fewer than 14 complete prior sessions")
    db.execute("CREATE TABLE IF NOT EXISTS alerts (signal TEXT PRIMARY KEY)")
    print("Watching Nifty 50 for paper entries and reversals through 15:30 IST.", flush=True)
    warned = False
    while (now := datetime.now(IST)) < closing:
        active = any(0 <= (now - opening).total_seconds() - m * 60 < FRESH_SECONDS for m in CHECKS)
        if active:
            try:
                page = api.get_candles(nifty, "1m", int(opening.timestamp() * 1000),
                                       int(now.timestamp() * 1000), include_partial=False)
            except Exception as exc:
                if type(exc).__name__ not in {"SahiConnectionException", "SahiTimeoutException", "SahiRateLimitException"}:
                    raise
                if not warned:
                    print(f"Feed temporarily unavailable ({type(exc).__name__}). Retrying.", flush=True)
                    warned = True
            else:
                warned = False
                received = datetime.now(IST)
                today = candles_by_day(page["candles"], now).get(opening.date(), {})
                for stamp, side, event, price in signals(history, today, opening, received):
                    if remember_signal(db, stamp):
                        notify(f"{stamp:%d %b %H:%M} IST · paper {side} {event} · Nifty {price:,.2f}")
        time.sleep(5)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--test-notification", action="store_true")
    args = parser.parse_args()
    if args.test_notification:
        notify("Test notification. This is not a market signal.")
        return 0
    try:
        import truststore
        truststore.inject_into_ssl()
        from sahiapi import SahiAPI
    except ImportError:
        parser.exit(1, "Install sahiapi and truststore in your Python environment.\n")
    if not sys.stdin.isatty():
        parser.exit(1, "Run in an interactive local terminal.\n")
    key_id = getpass("Sahi key ID: ").strip()
    secret = getpass("Sahi API secret: ").strip()
    code = getpass("Current six-digit authenticator code: ").strip()
    if not key_id or not secret or len(code) != 6 or not code.isascii() or not code.isdigit():
        parser.exit(1, "Enter your key ID, API secret and current six-digit code.\n")
    try:
        api = SahiAPI.from_credentials(key_id=key_id, secret=secret, totp=code, scopes=["marketdata.read"])
        del key_id, secret, code
        path = Path.home() / "Library" / "Application Support" / "Nifty Paper Alerts"
        path.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(path / "alerts.sqlite3") as db:
            watch(api, db)
    except KeyboardInterrupt:
        print("\nPaper alert stopped.")
    except ValueError as exc:
        # SDK errors may embed request information. Only show our own known messages.
        if str(exc) in {"Could not uniquely identify Nifty 50", "Sahi returned fewer than 14 complete prior sessions",
                        "Invalid candle price", "Invalid candle range", "Conflicting candle prices"}:
            parser.exit(1, f"{exc}\n")
        parser.exit(1, f"Sahi alert stopped ({type(exc).__name__}).\n")
    except Exception as exc:
        parser.exit(1, f"Sahi alert stopped ({type(exc).__name__}).\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
