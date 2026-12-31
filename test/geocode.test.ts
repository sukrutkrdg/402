import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/ssrf", () => ({ assertSafeUrl: async () => {} }));
import { geocode } from "@/lib/business-geo";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reply = (body: unknown) => {
  const f = vi.fn<(url: string) => Promise<Response>>(async () => Response.json(body));
  vi.stubGlobal("fetch", f);
  return f;
};

/** Geoapify's condition for selling these answers: both, with links, in every one. */
const BOTH = [
  { text: "Powered by Geoapify", url: "https://www.geoapify.com/" },
  { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
];

describe("geocode sources", () => {
  it.each([["k-test", false], ["", true]])("is listed only while the Geoapify key is set (%s)", async (key, hidden) => {
    vi.stubEnv("GEOAPIFY_API_KEY", key);
    vi.resetModules();
    const { SERVICES } = await import("@/lib/catalog");
    expect(SERVICES.find((s) => s.id === "geocode")!.hidden).toBe(hidden);
  }, 60_000);

  it("uses Nominatim without a key and asks once for a repeated question", async () => {
    const f = reply([{ display_name: "Gate", lat: "52.5", lon: "13.3", type: "x", address: { city: "Berlin" } }]);
    const a = await geocode({ q: "Gate A" });
    await geocode({ q: "gate a" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toContain("nominatim.openstreetmap.org");
    expect(a).toMatchObject({ found: true, count: 1, source: "OpenStreetMap Nominatim", results: [{ displayName: "Gate", lat: 52.5 }] });
  });

  it("uses Geoapify with a key and answers in the same shape", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "k-test");
    const row = { formatted: "Gate, Berlin", lat: 52.5, lon: 13.3, result_type: "building", rank: { importance: 0.7 }, city: "Berlin", housenumber: "1" };
    const f = reply({ results: [row] });
    const a = await geocode({ q: "Gate B" });
    expect(f.mock.calls[0][0]).toContain("api.geoapify.com");
    expect(a).toMatchObject({ found: true, results: [{ displayName: "Gate, Berlin", type: "building", importance: 0.7, address: { city: "Berlin", house_number: "1" } }] });
    expect(JSON.stringify(a)).not.toContain("k-test");
    expect(a.attribution).toEqual(BOTH);
    expect(await geocode({ lat: "1", lon: "2" })).toMatchObject({ mode: "reverse", found: true, attribution: BOTH });
    reply({ results: [] });
    expect(await geocode({ lat: "3", lon: "4" })).toMatchObject({ mode: "reverse", found: false, attribution: BOTH });
  });

  it("never puts the key in an error", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "k-test");
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { throw new Error(`failed ${u}`); }));
    const e = await geocode({ q: "Gate C" }).catch((x) => x);
    expect(e.status).toBe(502);
    expect(e.message).not.toContain("k-test");
  });
});
