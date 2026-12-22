/**
 * Official holiday lists that override the Nager.Date calendar where Nager is
 * known to be wrong.
 *
 * Japan: Nager.Date misses the "citizens' holiday" (国民の休日) sandwiched
 * between two holidays (22 Sep 2026) and some substitute holidays (22 Mar
 * 2027), and it drops a holiday that falls on a Sunday (3 May 2026) while
 * labelling its substitute day with the original's name. A paying caller
 * checked our answer against the Cabinet Office list and found the gap. The
 * Cabinet Office publishes the authoritative list as a Shift_JIS CSV covering
 * 1955 through next year, so for any year in that file we answer from it and
 * keep Nager only for English names and as a fallback.
 */

import "server-only";

export interface CalendarHoliday {
  date: string;
  localName: string;
  name: string;
  global: boolean;
  counties: string[] | null;
}

export const JP_CABINET_OFFICE_CSV = "https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv";
const TIMEOUT_MS = 8000;
const TTL_MS = 12 * 60 * 60 * 1000;
const UA = "x402-bazaar/1.0 (+https://402.com.tr)";

/** 休日 is the generic name the Cabinet Office uses for substitute and citizens' holidays. */
const GENERIC_JP = "休日";
const GENERIC_JP_EN = "Substitute or citizens' holiday";

let jpCache: { at: number; byYear: Map<number, Array<{ date: string; localName: string }>> } | null = null;

/** Parse the Cabinet Office CSV ("2026/9/22,休日") into ISO dates grouped by year. */
export function parseJpCsv(text: string): Map<number, Array<{ date: string; localName: string }>> {
  const byYear = new Map<number, Array<{ date: string; localName: string }>>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{4})\/(\d{1,2})\/(\d{1,2}),(.+)$/);
    if (!m) continue;
    const [, y, mo, d, name] = m;
    const date = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
    const year = Number(y);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year)!.push({ date, localName: name.trim() });
  }
  for (const list of byYear.values()) list.sort((a, b) => a.date.localeCompare(b.date));
  return byYear;
}

async function loadJp(): Promise<Map<number, Array<{ date: string; localName: string }>> | null> {
  if (jpCache && Date.now() - jpCache.at < TTL_MS) return jpCache.byYear;
  try {
    const res = await fetch(JP_CABINET_OFFICE_CSV, {
      headers: { "user-agent": UA, accept: "text/csv" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return jpCache?.byYear ?? null;
    const text = new TextDecoder("shift_jis").decode(await res.arrayBuffer());
    const byYear = parseJpCsv(text);
    if (byYear.size === 0) return jpCache?.byYear ?? null;
    jpCache = { at: Date.now(), byYear };
    return byYear;
  } catch {
    // A stale official list is still better than Nager's; none at all falls back.
    return jpCache?.byYear ?? null;
  }
}

export interface ResolvedCalendar {
  list: CalendarHoliday[];
  source: string;
  /** Set when an official override exists for this country but could not be used. */
  warning?: string;
}

/**
 * Return the holiday list to answer with for one country-year. `nager` is the
 * Nager.Date list already fetched for it (used for English names and as the
 * fallback).
 */
export async function resolveHolidays(country: string, year: number, nager: CalendarHoliday[]): Promise<ResolvedCalendar> {
  if (country !== "JP") return { list: nager, source: "Nager.Date" };

  const byYear = await loadJp();
  const official = byYear?.get(year);
  if (!official || official.length === 0) {
    return {
      list: nager,
      source: "Nager.Date",
      warning: byYear
        ? `The Cabinet Office list does not cover ${year} yet; answered from Nager.Date, which is known to miss some Japanese substitute and citizens' holidays.`
        : "The Cabinet Office list was unreachable; answered from Nager.Date, which is known to miss some Japanese substitute and citizens' holidays.",
    };
  }

  // English names come from Nager by Japanese name, not by date: Nager puts the
  // original holiday's name on a substitute day.
  const english = new Map<string, string>();
  for (const h of nager) if (h.localName && h.name) english.set(h.localName, h.name);

  const list = official.map((h) => ({
    date: h.date,
    localName: h.localName,
    name: h.localName === GENERIC_JP ? GENERIC_JP_EN : english.get(h.localName) ?? h.localName,
    global: true,
    counties: null,
  }));
  return { list, source: "Cabinet Office of Japan (official list)" };
}

/** Test hook. */
export function _resetOfficialHolidayCache() {
  jpCache = null;
}
