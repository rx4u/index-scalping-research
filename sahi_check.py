"""Check Nifty candles and option depth with a market-data key."""
import sys
from datetime import datetime, timedelta
from getpass import getpass
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def inspect_feed(api, now):
    ids = {row["id"] for row in api.get_instruments()
           if row["company_name"] == "Nifty 50" and row["segment"] == "NSE"}
    if len(ids) != 1:
        raise ValueError("Could not uniquely identify Nifty 50.")
    nifty = ids.pop()
    end = int(now.timestamp() * 1000)
    start = int((now - timedelta(days=7)).timestamp() * 1000)
    response = api.get_candles(nifty, "1m", start, end, include_partial=False)
    candles = [row for row in response["candles"] if row[0] + 60000 <= end]
    if not candles:
        raise ValueError("Sahi returned no completed Nifty candles.")
    last = max(candles, key=lambda row: row[0])
    stamp = datetime.fromtimestamp(last[0] / 1000, IST)
    print(f"Nifty candle {stamp:%d %b %Y %H:%M IST} · close {last[4] / 100:,.2f}")
    chain = api.get_option_chain(nifty)
    pairs = [row for row in chain["strikes"] if row.get("ce") and row.get("pe")]
    if not pairs:
        raise ValueError("Sahi returned no paired CE/PE strikes.")
    strike = min(pairs, key=lambda row: abs(row["strike"] - (chain.get("last_price") or last[4])))
    legs = {kind: strike[kind]["instrument_id"] for kind in ("ce", "pe")}
    quotes = api.get_quotes(list(legs.values()))["data"]
    print(f"Nifty expiry {chain['expiry']} · strike {strike['strike'] / 100:,.2f}")
    complete = True
    for kind, instrument in legs.items():
        quote = quotes.get(str(instrument)) or {}
        bids, asks = quote.get("best_buys") or (), quote.get("best_sells") or ()
        bids = [level["price"] for level in bids if level["price"] > 0 and level["qty"] > 0]
        asks = [level["price"] for level in asks if level["price"] > 0 and level["qty"] > 0]
        if not bids or not asks or max(bids) > min(asks):
            print(f"{kind.upper()} · no usable two-sided quote")
            complete = False
            continue
        print(f"{kind.upper()} · bid ₹{max(bids) / 100:,.2f} · ask ₹{min(asks) / 100:,.2f}")
    return complete


def main():
    try:
        from sahiapi import SahiAPI
    except ImportError:
        print("Install the official SDK with python -m pip install sahiapi", file=sys.stderr)
        return 1
    if not sys.stdin.isatty():
        print("Run the check in an interactive local terminal.", file=sys.stderr)
        return 1
    key_id = getpass("Sahi key ID: ").strip()
    secret = getpass("Sahi API secret: ").strip()
    if not key_id or not secret:
        print("Both credential fields are required.", file=sys.stderr)
        return 1
    totp = getpass("Current six-digit authenticator code (Enter for Regular key): ").strip()
    if totp and (len(totp) != 6 or not totp.isascii() or not totp.isdigit()):
        print("Enter the current six-digit authenticator code.", file=sys.stderr)
        return 1

    stage = "authentication"
    try:
        api = SahiAPI.from_credentials(key_id=key_id, secret=secret, totp=totp or None,
                                       scopes=["marketdata.read"])
        print("Read-only authentication succeeded.")
        stage = "market data"
        return 0 if inspect_feed(api, datetime.now(IST)) else 1
    except Exception as exc:
        name = type(exc).__name__
        print(f"Sahi {stage} failed ({name}).", file=sys.stderr)
        if name in {"SahiConnectionException", "SahiTimeoutException"}:
            print("Check network access to Sahi and try again.", file=sys.stderr)
        elif name == "SahiKeyNotApprovedException":
            print("Approve the Regular key in the Sahi dashboard.", file=sys.stderr)
        elif name == "SahiInvalidTotpException":
            print("Use a fresh authenticator code for this key and check your device clock.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
