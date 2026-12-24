import { describe, it, expect, afterEach, vi } from "vitest";
import { getAddress, type Hex } from "viem";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/zeroex-settler", () => ({ zeroExSettlers: async () => new Set(["0x5555555555555555555555555555555555555555"]) }));

import { EVM_CHAINS } from "@/lib/evm-chains";
import { evmSafeSwap, swapChainOf } from "@/lib/evm-swap";
import { guardTransaction, type Quote } from "@/lib/safe-swap";
import { SERVICES } from "@/lib/catalog";
import { zeroExCalldata } from "./fixtures/zero-ex-calldata";

/**
 * The table-built EVM arm. What matters for funds: the guard holds on every
 * chain, LCX is never asked where its contracts were not found on-chain, and a
 * chain stays hidden until it is verified with a paid production call.
 */
const TAKER: Hex = "0x1111111111111111111111111111111111111111";
const AH: Hex = "0x0000000000001fF3684f28c67538d4D072C22734";
const LCX_ROUTER: Hex = "0x0000000000b1ae06c96aB73FF4360d7AeAaB56F0";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("the chain table", () => {
  it("has unique ids, keys and prefixes, and checksummed major addresses", () => {
    expect(new Set(EVM_CHAINS.map((c) => c.id)).size).toBe(EVM_CHAINS.length);
    expect(new Set(EVM_CHAINS.map((c) => c.key)).size).toBe(EVM_CHAINS.length);
    expect(new Set(EVM_CHAINS.map((c) => c.prefix)).size).toBe(EVM_CHAINS.length);
    for (const c of EVM_CHAINS) {
      expect(c.viem.id).toBe(c.id);
      for (const [sym, m] of Object.entries(c.majors)) {
        if (m.address.toLowerCase() === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee") continue;
        expect(getAddress(m.address), `${c.key} ${sym}`).toBe(m.address);
      }
      for (const s of c.usdStables) expect(c.majors[s], `${c.key} stable ${s}`).toBeDefined();
    }
  });

  it("turns LCX off exactly where its contracts were not found", () => {
    const lcx = Object.fromEntries(EVM_CHAINS.map((c) => [c.key, c.lcx]));
    expect(lcx).toEqual({ ethereum: true, optimism: true, bsc: false, polygon: false, avalanche: false, linea: false, unichain: false, sonic: false, scroll: false, berachain: false, worldchain: false, robinhood: false });
  });

  it("does not collide with an existing service id", () => {
    const ids = SERVICES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps every unverified chain's services hidden", () => {
    for (const c of EVM_CHAINS) {
      for (const id of [`${c.prefix}-safe-swap`, `${c.prefix}-token-verdict`]) {
        const s = SERVICES.find((x) => x.id === id);
        expect(s, id).toBeDefined();
        expect(s!.hidden, id).toBe(!c.listed);
      }
    }
  });
});

const quoteTo = (to: string, chainId: number): Quote => ({
  router: "x",
  sell: { symbol: "USDC", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", amount: "10", amountBaseUnits: "10000000" },
  buy: { symbol: "WBTC", address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", amount: "0.0001", minAmount: "0.000099", amountBaseUnits: "10000", minAmountBaseUnits: "9900" },
  slippageBps: 100,
  needsApproval: null,
  insufficientBalance: false,
  transaction: { chainId, from: TAKER, to, data: "0x", value: "0", gas: null },
});

describe("the guard on a chain without LCX", () => {
  const polygon = swapChainOf(EVM_CHAINS.find((c) => c.key === "polygon")!);
  const optimism = swapChainOf(EVM_CHAINS.find((c) => c.key === "optimism")!);
  const known = (q: Quote, chain: { id: number; name: string; lcx?: boolean }) => guardTransaction(q, "10", TAKER, chain).find((c) => c.rule === "known swap contract")!.ok;

  it("does not accept the LCX router as a target on Polygon", () => {
    expect(known(quoteTo(LCX_ROUTER, 137), polygon)).toBe(false);
    expect(known(quoteTo(AH, 137), polygon)).toBe(true);
  });
  it("accepts it where LCX was found on-chain (Optimism)", () => {
    expect(known(quoteTo(LCX_ROUTER, 10), optimism)).toBe(true);
  });
  it("refuses a transaction for another chain", () => {
    const r = guardTransaction(quoteTo(AH, 1), "10", TAKER, polygon).find((c) => c.rule === "Polygon mainnet")!;
    expect(r.ok).toBe(false);
  });
});

describe("polygon-safe-swap end to end (0x only)", () => {
  it("never asks LCX, even in best mode, and returns GO for a clean major-to-major swap", async () => {
    vi.stubEnv("ZEROX_API_KEY", "k");
    vi.stubEnv("LCX_API_KEY", "lk");
    vi.stubEnv("BASE_SWAP_PROVIDER", "best");
    vi.stubEnv("BASE_SWAP_COMPARE", "1");
    const USDC = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
    const WBTC = "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6";
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init?: RequestInit) => {
        const url = String(u);
        urls.push(url);
        if (url.startsWith("https://api.0x.org/")) {
          return json({
            liquidityAvailable: true,
            buyAmount: "10000",
            minBuyAmount: "9900",
            sellAmount: "10000000",
            transaction: { to: AH, data: zeroExCalldata({ sellToken: USDC, sellAmount: 10_000_000n, buyToken: WBTC, recipient: TAKER, minOut: 9900n }), value: "0", gas: "300000" },
            issues: { allowance: null, balance: null },
            fees: { integratorFee: null, zeroExFee: null },
            route: { fills: [{ source: "QuickSwap", proportionBps: "10000" }] },
          });
        }
        const rpc = JSON.parse(String(init?.body ?? "{}")) as { id?: number };
        return json({ jsonrpc: "2.0", id: rpc.id ?? 1, result: `0x${(10n ** 24n).toString(16).padStart(64, "0")}` });
      }),
    );
    const r = (await evmSafeSwap("polygon")({ sell: "USDC", buy: "WBTC", amount: "10", taker: TAKER })) as Record<string, unknown>;
    expect(urls.some((u) => u.includes("lcx.com"))).toBe(false);
    expect(urls.find((u) => u.startsWith("https://api.0x.org/"))).toContain("chainId=137");
    expect(r.chain).toBe("polygon");
    expect(r.decision).toBe("GO");
  });
});
