/**
 * Must the nightly refresh start before its listings are due?
 *
 * A listing leaves Coinbase's index 30 days after its last payment and is due for
 * the next one after 21. That leaves nine nights, and a night pays for 20 listings
 * or 60 cents of them: enough when they are spread over the month, not when most
 * were paid for in the same few days. That is what the full sweep of 2026-12-25 did,
 * and what the catch-up of January 2027 does again.
 *
 * So each night works through the queue on paper, oldest first. If some listing
 * would be reached with fewer than SPARE_DAYS left, the refresh starts tonight.
 */
export const SPARE_DAYS = 7;

export function startEarly(
  listings: ReadonlyArray<{ daysLeft: number; cents: number }>,
  perNight: { count: number; cents: number },
): boolean {
  let night = 0;
  let count = 0;
  let cents = 0;
  for (const l of [...listings].sort((a, b) => a.daysLeft - b.daysLeft)) {
    if (count > 0 && (count >= perNight.count || cents + l.cents > perNight.cents)) {
      night++;
      count = 0;
      cents = 0;
    }
    count++;
    cents += l.cents;
    if (l.daysLeft - night < SPARE_DAYS) return true;
  }
  return false;
}
