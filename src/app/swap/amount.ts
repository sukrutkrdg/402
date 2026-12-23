/**
 * Normalise what a person types as an amount. One separator is the decimal
 * point ("1,5" and "1.5" are both 1.5). With more than one, the LAST is the
 * decimal point and the others group thousands: "1,000.50" and "1.000,50" are
 * both 1000.50; one mark repeated ("1,000,000") groups thousands. Typing "1.000.50" used to leave an unparseable field, and a
 * second comma was silently kept as a dot.
 */
export function normaliseAmount(raw: string): string {
  const s = raw.replace(/[^\d.,]/g, "");
  const seps = (s.match(/[.,]/g) ?? []).length;
  if (seps <= 1) return s.replace(",", ".");
  // The same mark repeated ("1,000,000", "1.000.000") only groups thousands.
  if (!(s.includes(".") && s.includes(","))) return s.replace(/[.,]/g, "");
  const last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  const tail = s.slice(last + 1);
  const head = s.slice(0, last).replace(/[.,]/g, "");
  return `${head}.${tail}`;
}
