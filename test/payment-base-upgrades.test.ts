import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { encodeFunctionData, erc20Abi, parseAbi } from "viem";

/**
 * Payment-rail integration tests for the Base protocol upgrades (`safe-earn`,
 * Fleet spend controls, prepaid `x-credit-token` auto-refunds, `x402`
 * non-settlement on upstream failure + replay protection, and `errorStatus`).
 */
const h = vi.hoisted(() => ({
  settled: [] as Array<{ service: string; price: string }>,
  revenue: [] as number[],
}));

vi.mock("@/lib/kv", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  const store = new LuaRedis();
  return {
    ...actual,
    ...kvBackedBy(store),
    kvSetNxResult: async (k: string, ttl: number) =>
      store.command(["SET", k, "1", "NX", "EX", ttl]) !== null ? "acquired" : "held",
    __store: store,
  };
});

vi.mock("@x402/next", () => ({
  withX402:
    (handler: (r: NextRequest) => Promise<Response>, config: { accepts: Array<{ price: string; payTo: string; network: string }> }) =>
    async (req: NextRequest) => {
      if (!req.headers.get("payment-signature")) {
        return new Response(JSON.stringify({ x402Version: 2, accepts: config.accepts }), { status: 402 });
      }
      const res = await handler(req);
      if (res.status < 400) {
        h.settled.push({ service: new URL(req.url).pathname, price: config.accepts[0].price });
      }
      return res;
    },
}));

// The vault's own asset and price are read on chain before anything is built.
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return {
    ...actual,
    createPublicClient: (cfg: Parameters<typeof actual.createPublicClient>[0]) => ({
      ...actual.createPublicClient(cfg),
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "asset") return "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
        if (functionName === "previewWithdraw") return 10n ** 20n;
        throw new Error(`unexpected chain read ${functionName}`);
      },
    }),
  };
});

vi.mock("@/lib/x402-server", () => ({
  getResourceServer: async () => ({}),
  facilitatorSupportsSolana: async () => false,
}));

vi.mock("@/lib/keepalive-economics", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    isOwnPayer: () => false,
    recordExternalRevenue: async (mills: number) => void h.revenue.push(mills),
  };
});

import * as kvModule from "@/lib/kv";
import type { LuaRedis } from "./helpers/lua-redis";
import { GET } from "@/app/api/x402/[service]/route";
import { mintCredits, creditHandle } from "@/lib/credits";
import { createChild } from "@/lib/fleet";
import { errorStatus } from "@/lib/health";
import { OUR_BUILDER_CODE, OUR_DATA_SUFFIX } from "@/lib/builder-suffix";

const store = (kvModule as unknown as { __store: LuaRedis }).__store;

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VAULT_ADDR = "0x0C7Bca9e3DD98396fFFF130E5E03097e3701e815";
const WALLET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const PAYER = "0x" + "cd".repeat(20);

const MORPHO_VAULT = {
  vaultId: "01a23de5-1ff9-7bbd-af0d-f534e0ea628b",
  provider: "morpho",
  withdrawalMode: "synchronous",
  asset: { address: USDC, symbol: "USDC", decimals: 6 },
  share: { address: VAULT_ADDR, symbol: "steakUSDC", decimals: 18 },
  vaultAddress: VAULT_ADDR,
  metrics: { tvlUsd: "5000000", apy: { oneDay: { totalBps: 512, baseBps: 512, rewardBps: 0 } } },
};

function signedPayment(nonce: string) {
  const auth = {
    from: PAYER,
    to: "0x" + "11".repeat(20),
    value: "30000",
    validAfter: "0",
    validBefore: "9999999999",
    nonce,
  };
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { scheme: "exact", network: "eip155:8453" },
      payload: { signature: "0x" + "99".repeat(65), authorization: auth },
    }),
  ).toString("base64");
}

function mockHealthyBaseEarn() {
  const boundedApprove = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [VAULT_ADDR, 100_000_000n],
  });
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/lend/vaults")) {
      return new Response(JSON.stringify({ vaults: [MORPHO_VAULT] }), { status: 200 });
    }
    if (url.includes("/lend/deposit")) {
      return new Response(
        JSON.stringify({
          version: "2.0.0",
          from: WALLET,
          chainId: "0x2105",
          calls: [
            { to: USDC, value: "0", data: boundedApprove },
            {
              to: VAULT_ADDR,
              value: "0",
              data: encodeFunctionData({ abi: parseAbi(["function deposit(uint256,address)"]), args: [100_000_000n, WALLET] }),
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

describe("Payment steps across new Base services (x402, prepaid credits & Fleet)", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    store.reset();
    h.settled.length = 0;
    h.revenue.length = 0;
    mockHealthyBaseEarn();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("maps every safe-earn input error to HTTP 400 and upstream errors to HTTP 502", () => {
    expect(errorStatus("Provide a valid 0x… wallet address (wallet=)")).toBe(400);
    expect(errorStatus('Invalid Base Earn vaultId "bad" (no vault found). Available vaultIds: a')).toBe(400);
    expect(errorStatus("Invalid amount: amount must be greater than 0 base units")).toBe(400);
    expect(errorStatus("Invalid deposit request rejected by Base Earn: insufficient balance")).toBe(400);
    expect(errorStatus("Base Earn vault discovery unavailable — not charged, retry shortly (HTTP 503)")).toBe(502);
    expect(errorStatus("Vault unavailable: no USDC vault on Base Earn is open for deposits — not charged")).toBe(502);
    expect(errorStatus("Vault contract read unavailable on Base — not charged, retry shortly")).toBe(502);
    expect(errorStatus("Base Earn deposit unavailable (HTTP 502) — not charged, retry shortly")).toBe(502);
  });

  it("enforces 402 Payment Required at $0.03 on unpaid calls AND blocks ?free=1 (noFreeTier)", async () => {
    const bareReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    const bareRes = await GET(bareReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(bareRes.status).toBe(402);
    const bareBody = (await bareRes.json()) as { accepts: Array<{ price: string; network: string }> };
    expect(bareBody.accepts[0].price).toBe("$0.03");
    expect(bareBody.accepts[0].network).toBe("eip155:8453");

    // Even with ?free=1 and x-402-free: 1, safe-earn must never run unpaid.
    const freeReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?free=1&wallet=${WALLET}&amount=100`, {
      headers: { "x-forwarded-for": "203.0.113.10", "x-402-free": "1" },
    });
    const freeRes = await GET(freeReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(freeRes.status).toBe(402);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("auto-refunds prepaid x-credit-token on 400 bad input and 502 upstream outage, then debits exact $0.03 on GO", async () => {
    const minted = await mintCredits(100, 1, true); // $1.00 = 100 cents
    const token = minted.creditToken;

    // 1) Invalid input (unknown vaultId) → 400 and full refund (0¢ lost).
    const badReq = new NextRequest(
      `https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100&vaultId=non-existent-vault`,
      { headers: { "x-credit-token": token, "x-forwarded-for": "203.0.113.11" } },
    );
    const badRes = await GET(badReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(badRes.status).toBe(400);

    // 2) Upstream 503 outage → 502 and full refund (0¢ lost).
    globalThis.fetch = vi.fn(async () => new Response("upstream down", { status: 503 })) as typeof fetch;
    const outageReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "x-credit-token": token, "x-forwarded-for": "203.0.113.11" },
    });
    const outageRes = await GET(outageReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(outageRes.status).toBe(502);

    // 3) Healthy call → debits exactly $0.03 from the intact $1.00 balance → $0.97 left!
    mockHealthyBaseEarn();
    const okReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "x-credit-token": token, "x-forwarded-for": "203.0.113.11" },
    });
    const okRes = await GET(okReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("x-paid-via")).toBe("credits");
    expect(okRes.headers.get("x-credit-balance")).toBe("97");
    const okBody = (await okRes.json()) as {
      paidVia: string;
      chargedUsd: number;
      creditBalanceUsd: number;
      data: {
        decision: string;
        builderCode: string;
        erc5792Batch: { version: string; capabilities: { dataSuffix: { value: string } } };
        receipt: { policyVersion: string };
      };
      related?: { services: Array<{ id: string }> };
    };
    expect(okBody.paidVia).toBe("credits");
    expect(okBody.chargedUsd).toBe(0.03);
    expect(okBody.creditBalanceUsd).toBe(0.97);
    expect(okBody.data.decision).toBe("GO");
    expect(okBody.data.builderCode).toBe(OUR_BUILDER_CODE);
    expect(okBody.data.erc5792Batch.capabilities.dataSuffix.value).toBe(OUR_DATA_SUFFIX);
    expect(okBody.data.receipt.policyVersion).toBe("safe-earn@1.0.0");
    expect(okBody.related?.services.map((s) => s.id)).toContain("yield-scout");
  });

  it("enforces Fleet child service allowlist and daily spend metering on safe-earn", async () => {
    const parent = await mintCredits(100, 1, true);
    const parentHandle = creditHandle(parent.creditToken);

    const swapOnlyChild = await createChild(parentHandle, {
      label: "swap-only-bot",
      dailyCapUsd: 0.5,
      allow: ["safe-swap"],
    });
    const deniedReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "x-credit-token": swapOnlyChild.childToken, "x-forwarded-for": "203.0.113.12" },
    });
    const deniedRes = await GET(deniedReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(deniedRes.status).toBe(403);
    const deniedBody = (await deniedRes.json()) as { charged: boolean; reason: string };
    expect(deniedBody.charged).toBe(false);
    expect(deniedBody.reason).toBe("not_allowed");

    const earnChild = await createChild(parentHandle, {
      label: "treasury-earn-bot",
      dailyCapUsd: 0.5,
      allow: ["safe-earn", "yield-scout"],
    });
    const allowedReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "x-credit-token": earnChild.childToken, "x-forwarded-for": "203.0.113.12" },
    });
    const allowedRes = await GET(allowedReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(allowedRes.status).toBe(200);
    const allowedBody = (await allowedRes.json()) as {
      chargedUsd: number;
      fleet: { spentTodayUsd: number; dailyCapUsd: number };
    };
    expect(allowedBody.chargedUsd).toBe(0.03);
    expect(allowedBody.fleet.spentTodayUsd).toBe(0.03);
    expect(allowedBody.fleet.dailyCapUsd).toBe(0.5);
  });

  it("does NOT settle x402 payment on upstream 502, releases replay lock for retry, and blocks replay after settlement", async () => {
    const payHeader = signedPayment("0x" + "77".repeat(32));

    // 1) Upstream down → 502, NOT settled, replay lock released!
    globalThis.fetch = vi.fn(async () => new Response("gateway timeout", { status: 504 })) as typeof fetch;
    const failReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "payment-signature": payHeader, "x-forwarded-for": "203.0.113.13" },
    });
    const failRes = await GET(failReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(failRes.status).toBe(502);
    expect(h.settled).toHaveLength(0);

    // 2) Honest retry with the SAME signed payment after upstream recovers → 200 & settled once at $0.03!
    mockHealthyBaseEarn();
    const retryReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "payment-signature": payHeader, "x-forwarded-for": "203.0.113.13" },
    });
    const retryRes = await GET(retryReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(retryRes.status).toBe(200);
    expect(h.settled).toEqual([{ service: "/api/x402/safe-earn", price: "$0.03" }]);
    expect(h.revenue).toEqual([30]); // 30 mills = $0.03

    // 3) Replay of the already-settled payment → 409 Conflict, 0 extra settlements!
    const replayReq = new NextRequest(`https://402.com.tr/api/x402/safe-earn?wallet=${WALLET}&amount=100`, {
      headers: { "payment-signature": payHeader, "x-forwarded-for": "203.0.113.13" },
    });
    const replayRes = await GET(replayReq, { params: Promise.resolve({ service: "safe-earn" }) });
    expect(replayRes.status).toBe(409);
    expect(h.settled).toHaveLength(1);
    expect(h.revenue).toHaveLength(1);
  });
});
