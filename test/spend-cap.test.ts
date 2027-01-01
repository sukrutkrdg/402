import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));

import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CREDIT_TIERS, DEFAULT_TIER } from "@/lib/credits";
import { SERVICES } from "@/lib/services";
import { allowPrice, DEFAULT_CLIENT_CAP_USD, spendCapHint } from "@/lib/spend-cap";

/**
 * Can a buyer with the standard client pay what we ask?
 *
 * Found 2027-01-01: @x402/core 2.23+ refuses a payment above $1. We moved to 2.28
 * on 2026-11-19, and from that day the credits page could not sell the $5 to $250
 * packs, and buy-credits without a tier asked every agent for a $5 payment its
 * client would not sign. Nothing failed on our side, so nothing told us. This uses
 * the real client: a new default there breaks a test here.
 */
const client = () => {
  const c = new x402Client();
  // A new key without money. Signing happens here; nothing is sent.
  c.register("eip155:8453", new ExactEvmScheme(privateKeyToAccount(generatePrivateKey())));
  return c;
};
const ask = (usd: number) =>
  ({
    x402Version: 2,
    resource: { url: "https://402.com.tr/api/x402/buy-credits" },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount: String(Math.round(usd * 1e6)),
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: "0x973a31858f4d2125f48c880542da11a2796f12d6",
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  }) as unknown as Parameters<x402Client["createPaymentPayload"]>[0];

describe("the standard x402 client", () => {
  it(`signs $${DEFAULT_CLIENT_CAP_USD} and refuses a cent more`, async () => {
    await expect(client().createPaymentPayload(ask(DEFAULT_CLIENT_CAP_USD))).resolves.toBeDefined();
    await expect(client().createPaymentPayload(ask(DEFAULT_CLIENT_CAP_USD + 0.01))).rejects.toThrow(/spendControls/);
  });

  it("can pay every service we list, and the pack sold when no tier is named", () => {
    const tooDear = SERVICES.filter((s) => Number(s.price.replace("$", "")) > DEFAULT_CLIENT_CAP_USD).map((s) => `${s.id} ${s.price}`);
    expect(tooDear).toEqual([]);
    expect(CREDIT_TIERS[DEFAULT_TIER].usd).toBeLessThanOrEqual(DEFAULT_CLIENT_CAP_USD);
    expect(SERVICES.find((s) => s.id === "buy-credits")?.price).toBe(`$${CREDIT_TIERS[DEFAULT_TIER].usd.toFixed(2)}`);
  });
});

describe("our credits page", () => {
  it.each(Object.values(CREDIT_TIERS).map((t) => t.usd))("can sell the $%s pack", async (usd) => {
    const c = client();
    allowPrice(c, usd);
    await expect(c.createPaymentPayload(ask(usd))).resolves.toBeDefined();
  });

  it("does not let a payment go above the price that was shown", async () => {
    const c = client();
    allowPrice(c, 5);
    await expect(c.createPaymentPayload(ask(5.01))).rejects.toThrow(/spendControls/);
  });

  it("keeps the default limit when no price, or a small one, was shown", async () => {
    for (const shown of [undefined, 0.03, Number.NaN]) {
      const c = client();
      allowPrice(c, shown);
      await expect(c.createPaymentPayload(ask(5))).rejects.toThrow(/spendControls/);
    }
  });

  it("passes the price of the chosen pack to the client", () => {
    const page = readFileSync(new URL("../src/app/credits/CreditsClient.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/connector, tiers\.find\(\(t\) => t\.tier === tier\)\?\.usd\)/);
    const hook = readFileSync(new URL("../src/lib/x402-wallet.ts", import.meta.url), "utf8");
    expect(hook).toMatch(/allowPrice\(client, shownUsd\)/);
  });
});

it("tells a buyer who pays from code how to take a larger pack", () => {
  expect(spendCapHint(5)).toContain('setSpendControls({ maxAmountPerPayment: "$5" })');
  expect(spendCapHint(1)).toBeNull();
  expect(spendCapHint(Number.NaN)).toBeNull();
});
