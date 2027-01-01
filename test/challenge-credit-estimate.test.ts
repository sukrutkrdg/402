import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@x402/next", () => ({ withX402: () => async () => new Response("{}", { status: 402 }) }));
vi.mock("@/lib/x402-server", () => ({ getResourceServer: async () => ({}), facilitatorSupportsSolana: async () => false }));

import { GET } from "@/app/api/x402/[service]/route";

describe("prepaid credit offer in payment challenges", () => {
  it.each([
    ["url-extract", "", "0.25", "250 calls"],
    ["geocode", "", "0.25", "83 calls"],
    ["token-risk", "", "0.25", "8 calls"],
    ["portfolio-scan", "", "0.25", "1 call "],
    ["url-to-json", "?list=true", "0.25", "4 calls"],
    ["deep-dd", "", "1", "1 call "],
    ["b20-dossier", "", "1", "1 call "],
  ])("%s%s offers a sufficient credit pack and the right number of calls", async (service, query, tier, calls) => {
    const res = await GET(
      new NextRequest(`https://402.com.tr/api/x402/${service}${query}`, {
        headers: { "x-forwarded-for": `10.210.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` },
      }),
      { params: Promise.resolve({ service }) },
    );
    expect(res.status).toBe(402);
    const body = await res.json();
    const offer = body.alternatives.find((a: { action: string }) => a.action === "buy-credits");
    expect(offer.priceUsdc).toBe(tier);
    expect(offer.url).toContain(`buy-credits?tier=${tier}`);
    expect(offer.gives.startsWith(calls)).toBe(true);
  });

  it("does not describe credit packs as calls to buy-credits", async () => {
    const res = await GET(new NextRequest("https://402.com.tr/api/x402/buy-credits?tier=5"), {
      params: Promise.resolve({ service: "buy-credits" }),
    });
    expect(res.status).toBe(402);
    const body = await res.json();
    const offer = body.alternatives.find((a: { action: string }) => a.action === "buy-credits");
    expect(offer.gives).toContain("Prepaid credits for paid services");
  });

  it("says how to pay a pack above the $1 that standard clients allow, and only then", async () => {
    const note = async (query: string) => {
      const res = await GET(new NextRequest(`https://402.com.tr/api/x402/buy-credits${query}`), { params: Promise.resolve({ service: "buy-credits" }) });
      return (await res.json()).spendLimit;
    };
    expect(await note("?tier=20")).toContain('maxAmountPerPayment: "$20"');
    expect(await note("?tier=1")).toBeUndefined();
    expect(await note("")).toBeUndefined();
  });

  it("offers the MPP route for Tempo only where it sells, and only while it is on", async () => {
    const offered = async (service: string) => {
      const res = await GET(new NextRequest(`https://402.com.tr/api/x402/${service}?address=0x1`), { params: Promise.resolve({ service }) });
      return (await res.json()).alternatives.find((a: { action: string }) => a.action === "pay-mpp")?.url;
    };
    vi.stubEnv("MPP_SECRET_KEY", "");
    expect(await offered("token-risk")).toBeUndefined();
    vi.stubEnv("MPP_SECRET_KEY", "k".repeat(32));
    expect(await offered("token-risk")).toBe("https://402.com.tr/api/mpp/token-risk?address=0x1");
    expect(await offered("buy-credits")).toBeUndefined();
    vi.unstubAllEnvs();
  });
});
