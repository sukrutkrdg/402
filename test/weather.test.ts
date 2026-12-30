import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ssrf", () => ({ assertSafeUrl: async () => {} }));
import { daily, weather } from "@/lib/weather";

const hour = (time: string, t: number, rain: number, six = false) => ({
  time,
  data: {
    instant: { details: { air_temperature: t, wind_speed: 3 } },
    ...(six ? {} : { next_1_hours: { summary: { symbol_code: "rain" }, details: { precipitation_amount: rain } } }),
    next_6_hours: { summary: { symbol_code: "cloudy" }, details: { precipitation_amount: 6 } },
  },
});

afterEach(() => vi.unstubAllGlobals());

describe("weather", () => {
  it("counts rain once per window and says how many hours a day covers", () => {
    const rows = daily([hour("2027-01-01T10:00:00Z", 4, 1), hour("2027-01-01T11:00:00Z", 6, 0.5), hour("2027-01-02T00:00:00Z", 2, 0, true)], 7);
    expect(rows[0]).toMatchObject({ minC: 4, maxC: 6, precipitationMm: 1.5, hoursCovered: 2 });
    expect(rows[1]).toMatchObject({ precipitationMm: 6, hoursCovered: 6 });
  });

  it("answers by coordinates and asks the source once while the forecast is fresh", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ properties: { meta: { updated_at: "x" }, timeseries: [hour("2020-01-01T10:00:00Z", 9, 0)] } }), { headers: { expires: new Date(Date.now() + 60_000).toUTCString() } }));
    vi.stubGlobal("fetch", f);
    const r = await weather({ lat: "41.01", lon: "28.98" });
    await weather({ lat: "41.01", lon: "28.98" });
    expect(r.now.temperatureC).toBe(9);
    expect(r.source).toContain("MET Norway");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("turns a dead source into 502, not a made-up answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    await expect(weather({ lat: "1", lon: "1" })).rejects.toMatchObject({ status: 502 });
  });

  it.each([{}, { lat: "41" }, { lat: "99", lon: "1" }, { city: "Istanbul", days: "9" }])("refuses bad input %j", async (p) => {
    await expect(weather(p as Record<string, string>)).rejects.toThrow();
  });
});
