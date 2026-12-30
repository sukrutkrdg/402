/** When a tokenized stock's reference price can be used. */
import { parseAbi } from "viem";

// Base's B20 tokens: 0 is transfer, 1 is mint, 2 is burn.
export const NOT_PAUSED = parseAbi(["function isPaused(uint8 feature) view returns (bool)"]);

/** Weekdays on which the New York Stock Exchange stays shut. */
const HOLIDAYS = new Set([
  "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);
const LAST_YEAR = 2027;
const NEW_YORK = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" });

/**
 * The feeds move from Sunday 20:00 to Friday 20:00 New York time. Four hours later on the
 * clock, that is simply Monday to Friday, and every trading day begins at midnight.
 * Returns the reason, or null when the market is open.
 */
export function marketClosed(now) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(new Date((now + 4 * 3600) * 1000)).map((x) => [x.type, x.value]));
  if (Number(p.year) > LAST_YEAR) return `this version knows the market holidays up to ${LAST_YEAR}; update the guard`;
  if (p.weekday === "Sat" || p.weekday === "Sun" || HOLIDAYS.has(`${p.year}-${p.month}-${p.day}`)) return "the US stock market is closed";
  return null;
}
