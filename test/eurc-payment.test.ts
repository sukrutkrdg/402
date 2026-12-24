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
