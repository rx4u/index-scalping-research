# Nifty Desk on Vercel

The hosted desk runs entirely in a browser. It opens with archived NSE minute candles and the frozen opposite-band paper signals. During market hours an authenticated Sahi connection supplies completed candles and option quotes. The desk displays signals and records simulations. Brokers receive no order requests.

## Deploy

1. Import `rx4u/index-scalping-research` into Vercel. Select **Other** for the framework preset and `web` for the root directory. The current code is on `codex/evidence-backtest`. Configure that branch for the deployment you want, or deploy after merging PR #1.
2. An archive-only deployment works immediately. To enable the Sahi endpoint, add these server environment variables in Vercel for the same deployment environment and redeploy.

| Variable | Value |
| --- | --- |
| `SAHI_KEY_ID` | Key ID of the Sahi TOTP market-data key |
| `SAHI_API_SECRET` | Secret issued with that key |
| `SAHI_TOTP_SEED` | Base32 authenticator setup secret for that key |
| `DESK_ACCESS_CODE` | A separate randomly generated password of at least 24 characters |

Use Vercel's sensitive environment-variable setting where available. Enter the values directly in Vercel. Do not commit them, prefix them with a public client variable prefix, or share them in chat. The six-digit code from an authenticator is short-lived. The server needs the setup seed to mint read-only tokens without daily manual entry. If only the codes are available, a dedicated market-data TOTP key whose setup seed you save is needed for that deployment.

3. During an NSE session, open the deployed URL, click **Connect Sahi** and enter only the desk access code. **Enable alerts** grants browser notification permission. Keep the connected tab open while expecting alerts. Closing or suspending the tab pauses polling and notifications.

The journal is stored in the current browser and can be exported as CSV. The displayed CE/PE quotes are snapshots. The journal accepts actual observed ask and bid values along with manually entered fees. Quotes and index signals are separate from simulated fill performance.

## Verification

`npm test` from this directory tests the rule, archived replay, TOTP and server access gate. Production authentication and live data depend on the deployment configuration. Minute candles are checked for completeness and signals more than 90 seconds old never generate a browser notification.

The bundled replay uses the Technovus November and December 2026 Nifty archives, revision `c47c644e2545619bdc7ba4f11e71de0e0820a931`. File hashes are stored in `public/archive.json`. [Archive](https://github.com/technovusin/nifty50-historical-data/tree/c47c644e2545619bdc7ba4f11e71de0e0820a931/1min/2026) · [Sahi API](https://docs.sahi.com/api/v1/reference/market-data/)
