import { describe, expect, it, vi } from "vitest";

const { kvMock } = vi.hoisted(() => ({
  kvMock: {
    kvConfigured: vi.fn(),
    kvGetNumber: vi.fn(),
    kvSet: vi.fn(),
    kvDecrBy: vi.fn(),
    kvIncrBy: vi.fn(),
    kvIncrByOnce: vi.fn(),
    kvLPush: vi.fn(),
    kvDel: vi.fn(),
  },
}));
vi.mock("@/lib/kv", () => kvMock);

import {
  DEFAULT_TIER,
  InvalidTierError,
  bookCreditSale,
  buyCredits,
  parseTier,
  tierPrice,
} from "@/lib/credits";
import { effectivePriceFor } from "@/lib/effective-price";
import { getService } from "@/lib/services";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/x402/[service]/route";

describe("canonical credit tiers", () => {
  it("defaults only when the tier is absent or empty", () => {
    expect(parseTier(undefined)).toBe(DEFAULT_TIER);
    expect(parseTier(null)).toBe(DEFAULT_TIER);
    expect(parseTier("")).toBe(DEFAULT_TIER);
  });

  it.each(["250 ", " 5", "5\t", "5\n", "abc", "05"])("rejects non-exact tier %j", (tier) => {
    expect(parseTier(tier)).toBeNull();
    expect(() => tierPrice(tier)).toThrow(InvalidTierError);
  });

  it("prices an exact tier", () => {
    expect(parseTier("250")).toBe("250");
    expect(tierPrice("250")).toBe("$250.00");
  });

  it("exposes a 400-class error for the route", async () => {
    const service = getService("buy-credits");
    expect(service).toBeTruthy();
    const req = new Request("https://402.test/api/x402/buy-credits?tier=250%20");
    const err = await effectivePriceFor(service!, req as never).catch((e) => e);
    expect(err).toBeInstanceOf(InvalidTierError);
    expect(err.status).toBe(400);

    const res = await GET(new NextRequest(req.url), { params: Promise.resolve({ service: "buy-credits" }) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Invalid tier/);
  });

  it("does not mint or book a whitespace-mutated tier", async () => {
    kvMock.kvConfigured.mockReturnValue(true);
    kvMock.kvIncrBy.mockResolvedValue(1);
    await expect(buyCredits({ tier: "250 " })).rejects.toThrow(/Invalid tier/);
    await bookCreditSale("250 ");
    expect(kvMock.kvIncrBy).not.toHaveBeenCalled();
  });
});