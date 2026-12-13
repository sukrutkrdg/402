import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/rate-limit", () => ({
  rateLimitKv: vi.fn().mockResolvedValue({ ok: true, retryAfterMs: 0 }),
  clientIp: vi.fn().mockReturnValue("203.0.113.7"),
}));
vi.mock("@/lib/x402-client", () => ({ getPayingFetch: vi.fn(), getBuyerAddress: vi.fn() }));
vi.mock("@/lib/store", () => ({ recordPayment: vi.fn() }));

import { POST } from "@/app/api/buy/route";
import { getConfig } from "@/lib/config";

const ENV_KEYS = ["NODE_ENV", "VERCEL_ENV", "ENABLE_BUYER", "BUY_ACCESS_TOKEN", "BUYER_PRIVATE_KEY"] as const;

function request(body: unknown, token?: string) {
  return new NextRequest("https://402.test/api/buy", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-buy-token": token } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  for (const key of ENV_KEYS) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buyer production defaults", () => {
  it("keeps the historical local default", () => {
    vi.stubEnv("NODE_ENV", "test");
    expect(getConfig().enableBuyer).toBe(true);
  });

  it("requires an explicit ENABLE_BUYER=true in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(getConfig().enableBuyer).toBe(false);
    vi.stubEnv("ENABLE_BUYER", "true");
    expect(getConfig().enableBuyer).toBe(true);
  });
});

describe("/api/buy fail-closed behavior", () => {
  it("returns 503 in production when the buyer is enabled without an access token", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ENABLE_BUYER", "true");

    const res = await POST(request({ serviceId: "token-risk", params: { address: "0x" + "1".repeat(40) } }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/BUY_ACCESS_TOKEN/);
  });

  it("returns 403 for buy-credits", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("ENABLE_BUYER", "true");
    vi.stubEnv("BUY_ACCESS_TOKEN", "secret");

    const res = await POST(request({ serviceId: "buy-credits", params: { tier: "5" } }, "secret"));
    expect(res.status).toBe(403);
  });

  it("returns 401 for a wrong access token", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("ENABLE_BUYER", "true");
    vi.stubEnv("BUY_ACCESS_TOKEN", "secret");

    const res = await POST(request({ serviceId: "token-risk", params: {} }, "wrong"));
    expect(res.status).toBe(401);
  });
});