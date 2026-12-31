import { afterEach, describe, expect, it, vi } from "vitest";

const sec = vi.hoisted(() => ({ v: {} as Record<string, unknown> }));
vi.mock("@/lib/arbitrum/token-security", () => ({ evmTokenSecurity: async () => sec.v, untestedSecurity: () => null, arbTokenSecurity: async () => sec.v }));
vi.mock("@/lib/bankr-launch", () => ({ bankrLaunch: async () => null, top10Excluding: () => null }));
const sol = vi.hoisted(() => ({ mint: {} as Record<string, unknown>, token: null as unknown, sellable: true }));
vi.mock("@/lib/solana/token-reads", () => ({
  readSplMint: async () => ({ program: "spl-token", mintAuthority: null, freezeAuthority: null, decimals: 6, supply: "1", extensions: [], ...sol.mint }),
  rugcheckSummary: async () => ({ scoreNormalised: 1, lpLockedPct: 1.5, risks: [] }),
  jupiterSell: async () => ({ sellable: sol.sellable, priceImpactPct: 0 }),
  jupiterShield: async () => [],
  jupiterToken: async () => sol.token,
}));

import { evmTokenVerdict } from "@/lib/arb-services";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { solTokenVerdict } from "@/lib/sol-token-verdict";

const TOKEN = "0x" + "11".repeat(20);
const clean = {
  tokenName: "T", tokenSymbol: "T", isHoneypot: false, cannotSellAll: false, buyTaxPct: 0, sellTaxPct: 0, isMintable: false,
  ownerRenounced: true, canTakeBackOwnership: false, hiddenOwner: false, transferPausable: false, isBlacklisted: false,
  slippageModifiable: false, personalSlippageModifiable: false, antiWhaleModifiable: false, ownerChangeBalance: false,
  selfdestruct: false, isProxy: false, isOpenSource: true, holderCount: 500_000, lpLockedPct: 0, top10Pct: null, topHolders: [],
};
const pool = (usd: number, o = {}) => ({ chainId: "arbitrum", baseToken: { address: TOKEN }, quoteToken: { address: "0x2" }, liquidity: { usd }, ...o });
type Reply = { verdict: string; reasons: string[]; detail: { context?: string } };
async function evm(o: object = {}, pools: unknown = [pool(5_000_000)], status = 200) {
  sec.v = { ...clean, ...o };
  const f = vi.fn(async (_url: string) => new Response(JSON.stringify(pools), { status }));
  vi.stubGlobal("fetch", f);
  return { ...((await evmTokenVerdict({ goplusId: "42161", key: "arbitrum", name: "Arbitrum" }, { address: TOKEN })) as unknown as Reply), asked: f.mock.calls.map((c) => c[0]) };
}
afterEach(() => vi.unstubAllGlobals());

describe("unlocked liquidity on EVM chains", () => {
  it("is context on an established token, not a rug warning", async () => {
    const r = await evm();
    expect(r.verdict).toBe("SAFE");
    expect(r.detail.context).toMatch(/0% of LP is locked, which is normal.*500,000 holders.*Arbitrum DEX liquidity/);
    expect(r.asked).toEqual([`https://api.dexscreener.com/token-pairs/v1/arbitrum/${TOKEN}`]);
  });

  it("keeps every other warning on such a token", async () => {
    const r = await evm({ isProxy: true, isBlacklisted: true });
    expect(r.verdict).toBe("CAUTION");
    expect(r.reasons).toHaveLength(2);
    expect(r.reasons.join()).not.toMatch(/rug setup/);
  });

  it.each<[string, object, unknown, number]>([
    ["few holders", { holderCount: 1000 }, [pool(5e6)], 200],
    ["unknown holders", { holderCount: null }, [pool(5e6)], 200],
    ["shallow pools", {}, [pool(900_000)], 200],
    ["pools of another chain", {}, [pool(5e6, { chainId: "base" })], 200],
    ["pools of another token", {}, [pool(5e6, { baseToken: { address: "0x3" } })], 200],
    ["no answer about pools", {}, [], 500],
    ["a strange answer about pools", {}, { pairs: null }, 200],
    ["a hidden owner", { hiddenOwner: true }, [pool(5e6)], 200],
  ])("still warns with %s", async (_n, o, pools, status) => {
    const r = await evm(o, pools, status);
    expect(r.verdict).toBe("CAUTION");
    expect(r.reasons.join()).toMatch(/0% of LP is locked — rug setup/);
    expect(r.detail.context).toBeUndefined();
  });

  it("never softens a honeypot, and asks nothing when the liquidity is locked", async () => {
    expect((await evm({ isHoneypot: true })).verdict).toBe("AVOID");
    expect((await evm({ lpLockedPct: 90 })).asked).toEqual([]);
  });

  it("knows the pool data name of every chain we serve", async () => {
    for (const c of Object.values(EVM_CHAINS)) {
      sec.v = clean;
      const f = vi.fn(async (_url: string) => new Response("[]"));
      vi.stubGlobal("fetch", f);
      await evmTokenVerdict(c, { address: TOKEN });
      expect(f.mock.calls.some((x) => x[0].includes("/token-pairs/v1/")), c.name).toBe(true);
    }
  });
});

describe("unlocked liquidity on Solana", () => {
  const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  const run = async (token: unknown, mint = {}, sellable = true) => {
    Object.assign(sol, { token, mint, sellable });
    return (await solTokenVerdict({ mint: MINT })) as unknown as Reply;
  };
  const known = { holders: 800_000, liquidityUsd: 4_000_000, verified: true };

  it("is context on a verified, established token", async () => {
    const r = await run(known);
    expect(r.verdict).toBe("SAFE");
    expect(r.detail.context).toMatch(/normal for a token like this.*Solana DEX liquidity/);
    const usdc = await run(known, { freezeAuthority: "F", mintAuthority: "M" });
    expect(usdc.verdict).toBe("CAUTION");
    expect(usdc.reasons.join()).not.toMatch(/rug setup/);
  });

  it("still warns otherwise", async () => {
    for (const t of [null, { ...known, verified: false }, { ...known, holders: 900 }, { ...known, liquidityUsd: null }]) expect((await run(t)).reasons.join()).toMatch(/rug setup/);
    expect((await run(known, {}, false)).reasons.join()).toMatch(/rug setup/);
  });
});
