/**
 * The second source behind the EVM token verdicts, for tokens GoPlus knows but
 * could not test for sellability. It leaves that blank on many upgradeable
 * tokens, native USDC on Optimism among them, and the verdict was UNKNOWN.
 *
 * It asks the chain itself: can real holders send the token to its largest pool
 * right now? That is the step a honeypot blocks in a sale. Read-only calls, no key.
 *
 * What it does NOT prove: that every holder can sell. A scam can let its own
 * wallets through, and the holders tested are the largest ones. So it is used only
 * where that trick is expensive (many holders and real liquidity), it needs two
 * holders to succeed, and a verdict built on it is never better than CAUTION.
 * Anything missing or failing returns null, and the verdict stays UNKNOWN.
 */
import "server-only";
import { createPublicClient, http, type Transport } from "viem";
import type { ArbSecurity } from "./arbitrum/token-security";
import { ethTransport } from "./eth-transport";
import { dexPairsOn } from "./established";
import { EVM_CHAINS } from "./evm-chains";

export const MIN_HOLDERS = 50_000;
export const MIN_LIQUIDITY_USD = 250_000;
const MAX_TESTED = 5;
const MIN_PASSED = 2;

export interface SellCheck {
  tested: number;
  passed: number;
  pool: string;
  liquidityUsd: number;
  /** Percent lost on the way to the pool; null where the RPC cannot measure it. */
  taxPct: number | null;
  /** The contract answers paused() / isBlacklisted(): those powers exist. */
  pausable: boolean;
  blacklist: boolean;
}

const word = (a: string) => a.toLowerCase().replace("0x", "").padStart(64, "0");
const balanceOf = (a: string) => `0x70a08231${word(a)}`;
const transfer = (to: string, n: bigint) => `0xa9059cbb${word(to)}${n.toString(16).padStart(64, "0")}`;
const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-f]{40}$/i.test(a);
const isBool = (r: string | null) => r !== null && /^0x0{63}[01]$/.test(r);

function transportOf(goplusId: string): Transport | null {
  if (goplusId === "42161") return http(process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc", { timeout: 5000, retryCount: 1 });
  const def = EVM_CHAINS.find((c) => c.goplusId === goplusId);
  if (!def) return null;
  return def.id === 1 ? ethTransport(5000) : http(process.env[def.rpcEnv] || def.rpcFallback, { timeout: 5000, retryCount: 1 });
}

export async function onchainSellCheck(goplusId: string, token: string, s: ArbSecurity): Promise<SellCheck | null> {
  if ((s.holderCount ?? 0) < MIN_HOLDERS) return null;
  const transport = transportOf(goplusId);
  const pairs = transport ? await dexPairsOn(goplusId, token) : null;
  if (!transport || !pairs) return null;
  const liquidityUsd = pairs.reduce((t, p) => t + (Number(p.liquidity?.usd) || 0), 0);
  // Uniswap v4 pools have a 32-byte id and no address of their own: they cannot be sent to.
  const pool = pairs.filter((p) => isAddress(p.pairAddress)).sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0]?.pairAddress;
  const holders = (s.topHolders ?? []).filter((h) => isAddress(h.address) && h.address !== pool?.toLowerCase() && !/^0x0{36}/.test(h.address));
  if (!pool || liquidityUsd < MIN_LIQUIDITY_USD || holders.length < MIN_PASSED) return null;

  const client = createPublicClient({ transport });
  const call = async (data: string, from?: string): Promise<string | null> => {
    try {
      return (await client.request({ method: "eth_call", params: [{ ...(from ? { from: from as `0x${string}` } : {}), to: token as `0x${string}`, data: data as `0x${string}` }, "latest"] })) ?? null;
    } catch {
      return null;
    }
  };

  // Ordinary wallets first: a contract may be a vault that never sells.
  const chosen = [...holders].sort((a, b) => Number(a.isContract) - Number(b.isContract)).slice(0, MAX_TESTED);
  const [paused, blacklisted, sent] = await Promise.all([
    call("0x5c975abb"),
    call(`0xfe575a87${word(pool)}`),
    Promise.all(
      chosen.map(async (h) => {
        const bal = await call(balanceOf(h.address));
        const have = bal && /^0x[0-9a-f]{1,64}$/i.test(bal) ? BigInt(bal) : 0n;
        // GoPlus holder lists lag: a wallet that has since emptied says nothing about the token.
        if (have === 0n) return null;
        const amount = have / 1000n || have;
        const r = await call(transfer(pool, amount), h.address);
        // Some old tokens (USDT on Ethereum) return nothing on success; an explicit false is a refusal.
        return { from: h.address, amount, ok: r !== null && (r === "0x" || /^0x0{63}1$/.test(r)) };
      }),
    ),
  ]);
  const tested = sent.filter((x) => x !== null);
  const passed = tested.filter((x) => x.ok);
  // Most of those that still hold the token must get through, not just two of five.
  if (passed.length < MIN_PASSED || passed.length * 2 <= tested.length) return null;

  let taxPct: number | null = null;
  try {
    const { from, amount } = passed[0];
    const read = { to: token, data: balanceOf(pool) };
    const r = (await client.request({
      method: "eth_simulateV1" as never,
      params: [{ blockStateCalls: [{ calls: [read, { from, to: token, data: transfer(pool, amount) }, read] }] }, "latest"] as never,
    })) as { calls?: { status?: string; returnData?: string }[] }[];
    const c = r?.[0]?.calls;
    const [before, after] = [c?.[0]?.returnData ?? "", c?.[2]?.returnData ?? ""];
    if (c?.[1]?.status === "0x1" && [before, after].every((x) => /^0x[0-9a-f]{64}$/i.test(x))) {
      const got = BigInt(after) - BigInt(before);
      taxPct = Math.min(100, Math.max(0, 100 - Number((got * 10_000n) / amount) / 100));
    }
  } catch {
    // Not every public RPC has eth_simulateV1. The tax then stays unknown, and the verdict says so.
  }
  return { tested: tested.length, passed: passed.length, pool, liquidityUsd: Math.round(liquidityUsd), taxPct, pausable: isBool(paused), blacklist: isBool(blacklisted) };
}

/**
 * The verdict a guarded swap acts on. An answer that rests on the on-chain sell check is enough to
 * inform a reader, not to let a swap through: there it counts as UNKNOWN, as before that check existed.
 */
export function swapVerdict<T extends { verdict: "SAFE" | "CAUTION" | "AVOID" | "UNKNOWN"; reasons: string[]; detail?: unknown }>(v: T): T {
  const rests = Boolean((v.detail as { onchainSellCheck?: unknown } | undefined)?.onchainSellCheck);
  return rests && v.verdict !== "AVOID" ? { ...v, verdict: "UNKNOWN" as const, confidence: "low" } : v;
}
