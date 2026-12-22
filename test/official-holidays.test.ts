import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { JP_CSV_2026_2027_B64 } from "./fixtures/jp-cabinet-office-2026-2027";

/**
 * A paying caller checked holiday-calendar?country=JP&year=2026 against the
 * Cabinet Office list: 22 Sep 2026 (citizens' holiday between Respect for the
 * Aged Day and Autumnal Equinox Day) was missing, and so was 22 Mar 2027
 * (substitute holiday). Both came from Nager.Date. Japan is now answered from
 * the Cabinet Office CSV for every year that file covers.
 */
vi.mock("server-only", () => ({}));

// Nager.Date's real answer for JP 2026 (fetched 2026-12-22): no 2026-09-22, no 2026-05-03.
const NAGER_JP_2026 = [{"date":"2026-01-01","localName":"元日","name":"New Year's Day","global":true,"counties":null},{"date":"2026-01-12","localName":"成人の日","name":"Coming of Age Day","global":true,"counties":null},{"date":"2026-02-11","localName":"建国記念の日","name":"Foundation Day","global":true,"counties":null},{"date":"2026-02-23","localName":"天皇誕生日","name":"The Emperor's Birthday","global":true,"counties":null},{"date":"2026-03-20","localName":"春分の日","name":"Vernal Equinox Day","global":true,"counties":null},{"date":"2026-04-29","localName":"昭和の日","name":"Shōwa Day","global":true,"counties":null},{"date":"2026-05-06","localName":"憲法記念日","name":"Constitution Memorial Day","global":true,"counties":null},{"date":"2026-05-04","localName":"みどりの日","name":"Greenery Day","global":true,"counties":null},{"date":"2026-05-05","localName":"こどもの日","name":"Children's Day","global":true,"counties":null},{"date":"2026-07-20","localName":"海の日","name":"Marine Day","global":true,"counties":null},{"date":"2026-08-11","localName":"山の日","name":"Mountain Day","global":true,"counties":null},{"date":"2026-09-21","localName":"敬老の日","name":"Respect for the Aged Day","global":true,"counties":null},{"date":"2026-09-23","localName":"秋分の日","name":"Autumnal Equinox Day","global":true,"counties":null},{"date":"2026-10-12","localName":"スポーツの日","name":"Sports Day","global":true,"counties":null},{"date":"2026-11-03","localName":"文化の日","name":"Culture Day","global":true,"counties":null},{"date":"2026-11-23","localName":"勤労感謝の日","name":"Labour Thanksgiving Day","global":true,"counties":null}];

const csvBytes = () => Uint8Array.from(Buffer.from(JP_CSV_2026_2027_B64, "base64"));
let csvOk = true;
const fetchMock = vi.fn();

beforeEach(() => {
  vi.resetModules();
  csvOk = true;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.includes("cao.go.jp")) {
      if (!csvOk) throw new Error("network down");
      return { ok: true, status: 200, arrayBuffer: async () => csvBytes().buffer };
    }
    const [, year, country] = u.match(/PublicHolidays\/(\d{4})\/([A-Z]{2})/) ?? [];
    let list: unknown[] = [];
    if (country === "JP" && year === "2026") list = NAGER_JP_2026;
    else if (country === "JP") list = [{ date: `${year}-01-01`, localName: "元日", name: "New Year's Day", global: true, counties: null }];
    else if (country === "TR") list = [{ date: `${year}-04-23`, localName: "Ulusal Egemenlik", name: "National Sovereignty Day", global: true, counties: null }];
    return { ok: true, status: 200, json: async () => list };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const dates = (r: unknown) => (r as { holidays: Array<{ date: string }> }).holidays.map((h) => h.date);

describe("holiday-calendar answers Japan from the Cabinet Office list", () => {
  it("includes 22 Sep 2026 and 3 May 2026, which Nager.Date misses", async () => {
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = (await holidayCalendar({ country: "JP", year: "2026" })) as Record<string, unknown>;
    expect(dates(r)).toContain("2026-09-22");
    expect(dates(r)).toContain("2026-05-03");
    expect(r.count).toBe(18);
    expect(r.source).toMatch(/Cabinet Office/);
    expect(r.warning).toBeUndefined();
  }, 30_000); // first import pulls qrcode + viem

  it("includes the 22 Mar 2027 substitute holiday", async () => {
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = await holidayCalendar({ country: "JP", year: "2027" });
    expect(dates(r)).toContain("2027-03-22");
  });

  it("names substitute days generically, not after the original holiday", async () => {
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = (await holidayCalendar({ country: "JP", year: "2026" })) as { holidays: Array<{ date: string; name: string; localName: string }> };
    const may6 = r.holidays.find((h) => h.date === "2026-05-06")!;
    expect(may6.localName).toBe("休日");
    expect(may6.name).toBe("Substitute or citizens' holiday");
    expect(r.holidays.find((h) => h.date === "2026-05-03")!.name).toBe("Constitution Memorial Day");
  });

  it("falls back to Nager.Date with a warning when the official list is unreachable", async () => {
    csvOk = false;
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = (await holidayCalendar({ country: "JP", year: "2026" })) as Record<string, unknown>;
    expect(r.source).toBe("Nager.Date");
    expect(String(r.warning)).toMatch(/unreachable/);
  });

  it("falls back with a warning for a year the official list does not cover", async () => {
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = (await holidayCalendar({ country: "JP", year: "2030" })) as Record<string, unknown>;
    expect(r.source).toBe("Nager.Date");
    expect(String(r.warning)).toMatch(/does not cover 2030/);
  });

  it("leaves other countries on Nager.Date and never fetches the Japanese list for them", async () => {
    const { holidayCalendar } = await import("@/lib/business-office");
    const r = (await holidayCalendar({ country: "TR", year: "2026" })) as Record<string, unknown>;
    expect(r.source).toBe("Nager.Date");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("cao.go.jp"))).toBe(false);
  });
});

describe("business-days uses the same official Japanese list", () => {
  it("skips 21-23 Sep 2026 (three holidays in a row)", async () => {
    const { businessDays } = await import("@/lib/reference");
    const r = (await businessDays({ country: "JP", from: "2026-09-18", add: "1" })) as Record<string, unknown>;
    expect(r.resultDate).toBe("2026-09-24");
    expect(r.holidaySources).toEqual(["Cabinet Office of Japan (official list)"]);
  });
});
