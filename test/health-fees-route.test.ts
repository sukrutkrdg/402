import { describe, it, expect, afterEach, vi } from "vitest";

/**
 * A missing or mistyped fee env var turns that swap fee off with no error —
 * swaps keep working and pay us nothing. /api/health/fees is how the outside
 * monitor notices: ok only when every fee is on, and `off` names the ones that
 * are not.
 */

const BASE_RECIPIENT = "0x973a31858f4d2125f48c880542da11a2796f12d6";

async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return (await import("@/app/api/health/fees/route")).GET;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const ALL_ON = {
  BASE_SWAP_FEE_BPS: "30",
  BASE_SWAP_FEE_RECIPIENT: BASE_RECIPIENT,
  NEAR_INTENTS_FEE_BPS: "30",
  NEAR_INTENTS_FEE_RECIPIENT: "x402bazaar.near",
  SOLANA_PAY_TO: "So1anaPayToAddress1111111111111111111111111",
  SOL_SWAP_FEE_BPS: "30",
};

describe("/api/health/fees", { timeout: 60_000 }, () => {
  it("is ok when every fee is on", async () => {
    const GET = await load(ALL_ON);
    const body = await GET().json();
    expect(body.ok).toBe(true);
    expect(body.off).toEqual([]);
    expect(body.fees.base).toEqual({ on: true, bps: 30 });
  });

  it("names the base fee when its rate is missing", async () => {
    const GET = await load({ ...ALL_ON, BASE_SWAP_FEE_BPS: "" });
    const body = await GET().json();
    expect(body.ok).toBe(false);
    expect(body.off).toEqual(["base"]);
  });

  it("names the NEAR fee when the recipient is not a NEAR account", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const GET = await load({ ...ALL_ON, NEAR_INTENTS_FEE_RECIPIENT: "Not A Near Account!" });
    const body = await GET().json();
    expect(body.off).toEqual(["near"]);
  });

  it("names the Solana fee when there is no payout wallet", async () => {
    const GET = await load({ ...ALL_ON, SOLANA_PAY_TO: "" });
    const body = await GET().json();
    expect(body.off).toContain("solana");
  });

  it("never exposes a recipient address", async () => {
    const GET = await load(ALL_ON);
    const text = JSON.stringify(await GET().json());
    expect(text).not.toContain(BASE_RECIPIENT);
    expect(text).not.toContain("x402bazaar.near");
  });
});
