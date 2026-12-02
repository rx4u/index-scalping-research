const IST = 330 * 60000;
export const CHECKS = Array.from({length: 12}, (_, i) => 15 + i * 30);
export const clock = minute => {
  const total = 555 + minute;
  return [Math.floor(total / 60), total % 60].map(x => String(x).padStart(2, "0")).join(":");
};
export const indiaDate = timestamp => new Date(timestamp + IST).toISOString().slice(0, 10);
export const sessionOpen = date => Date.parse(date + "T09:15:00+05:30");

export function group(rows, now) {
  const dates = new Map();
  for (const row of rows) {
    const [timestamp, open, high, low, close] = row;
    if (!Number.isInteger(timestamp) || timestamp % 60000 || timestamp + 60000 > now ||
        ![open, high, low, close].every(p => Number.isFinite(p) && p > 0) ||
        low > Math.min(open, close) || high < Math.max(open, close)) continue;
    const date = indiaDate(timestamp);
    const minute = (timestamp - sessionOpen(date)) / 60000;
    if (minute < 0 || minute >= 375) continue;
    if (!dates.has(date)) dates.set(date, new Map());
    const day = dates.get(date);
    if (day.has(minute) && day.get(minute).some((v, i) => v !== row[i])) {
      throw new Error("Conflicting candle data");
    }
    day.set(minute, row.slice(0,5));
  }
  return dates;
}

export function evaluate(dates, date, now) {
  const day = dates.get(date) ?? new Map();
  const history = [...dates.keys()].filter(key => key < date && dates.get(key).size === 375)
    .sort().slice(-14).map(key => dates.get(key));
  const opening = day.get(0)?.[1];
  const prior = history.at(-1)?.get(374)[4];
  const checks = [], events = [];
  let side = 0;
  let processed = 0;
  for (const minute of CHECKS) {
    const timestamp = sessionOpen(date) + minute * 60000;
    if (timestamp > now || history.length < 14 || !opening) break;
    let contiguous = true;
    for (let i = processed; i < minute; i++) if (!day.has(i)) { contiguous = false; break; }
    if (!contiguous) break;
    processed = minute;
    const band = history.reduce((sum, h) => sum + Math.abs(h.get(minute - 1)[4] / h.get(0)[1] - 1), 0) / 14;
    const upper = Math.max(opening, prior) * (1 + band);
    const lower = Math.min(opening, prior) * (1 - band);
    const close = day.get(minute - 1)[4];
    const direction = Number(close > upper) - Number(close < lower);
    const check = {minute, timestamp, upper, lower, close};
    checks.push(check);
    if (direction && direction !== side) {
      events.push({...check, side: direction === 1 ? "Long" : "Short", type: side ? "Reversal" : "Entry"});
      side = direction;
    }
  }
  return {date, history: history.length, candles: [...day.values()].sort((a,b) => a[0]-b[0]), checks, events};
}
