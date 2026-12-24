import { describe, it, expect, vi, afterEach } from "vitest";
vi.mock("server-only", () => ({}));
import { eurcAmount, eurcEnabled, EURC_BASE } from "@/lib/eurc-payment";

describe("EURC payment prototype", () => {
  afterEach(() => { delete process.env.ACCEPT_EURC; });
  it("is off unless ACCEPT_EURC=1", () => {
    expect(eurcEnabled()).toBe(false);
    process.env.ACCEPT_EURC = "1";
    expect(eurcEnabled()).toBe(true);
  });
  it("converts the USD price at the EUR rate, rounded up, with EURC's EIP-712 domain", () => {
    expect(eurcAmount("$0.03", 1.07)).toEqual({ asset: EURC_BASE, amount: "28038", extra: { name: "EURC", version: "2" } });
    expect(eurcAmount("$0.05", 1)).toMatchObject({ amount: "50000" });
  });
  it("no rate or a bad price: no EURC entry", () => {
    expect(eurcAmount("$0.03", null)).toBeNull();
    expect(eurcAmount("free", 1.07)).toBeNull();
  });
});

describe("EURC rate guard (audit 2026-12-24)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  const feed = (usd: unknown) => vi.fn(async () => new Response(JSON.stringify({ rates: { USD: usd } })));
  it("ignores an implausible EUR/USD", async () => {
    vi.stubGlobal("fetch", feed(0.6));
    const { eurUsdRate } = await import("@/lib/eurc-payment");
    expect(await eurUsdRate()).toBeNull();
  });
  it("accepts a plausible one", async () => {
    vi.stubGlobal("fetch", feed(1.08));
    const { eurUsdRate } = await import("@/lib/eurc-payment");
    expect(await eurUsdRate()).toBe(1.08);
  });
});
