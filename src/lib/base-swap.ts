/**
 * Base swap — an executable swap on Base, routed by the 0x Swap API across the
 * DEXes there (Uniswap, Aerodrome, Balancer, Curve and more) for the best price.
 *
 * Returns a ready-to-sign transaction for the agent's own wallet (`taker`). We
 * never hold funds or keys: the agent approves 0x's AllowanceHolder contract if
 * asked, then sends the transaction itself.
 *
 * Integrator fee: when BASE_SWAP_FEE_BPS is set, 0x takes that share of the
 * trade inside the same transaction and delivers it to BASE_SWAP_FEE_RECIPIENT
 * (default PAY_TO_ADDRESS) — no withdrawal step, no split. Off when unset.
 *
 * LCX Liberty DEX (optional, LCX_API_KEY — key at dex.lcx.com/dashboard) is a
 * second quote source beside 0x, in base-swap-lcx.ts. BASE_SWAP_PROVIDER=lcx
 * serves it and falls back to 0x on any failure; =best asks both at once and
 * serves the larger guaranteed minimum out net of each one's fee (ties: the
 * larger headline, then 0x); BASE_SWAP_COMPARE=1 asks both
 * and logs both while the chosen provider keeps serving. Unset: 0x only. LCX
 * charges the fee rate it registered for the fee recipient, read from its quote.
 *
 * Buying a token that is not a major: run through sellability first (honeypot,
 * sell tax); a token that cannot be sold is refused (not charged) unless force=1.
 *
 * Needs ZEROX_API_KEY (free at dashboard.0x.org).
 *
 * The same path serves Arbitrum (arb-swap.ts): swapOn(chain, params) takes the
 * chain's id, majors, RPC client and sellability check; 0x and LCX both quote
 * there, with the same fee recipient and rate and the same checks.
 */

import "server-only";
import { withBuilderCode } from "./builder-attribution";
import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, parseUnits, getAddress, type Address, type PublicClient } from "viem";
import { base } from "viem/chains";
import { baseTransport } from "./base-transport";
import { sellability } from "./sellability";
import { lcxBaseQuote, FEE_CONTRACT } from "./base-swap-lcx";

const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
/** Tether USDT on Ethereum L1 reverts on approve(spender, newAmount) when current allowance > 0 unless reset to 0 first. */
export const ETH_MAINNET_USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";

/** Majors: named by symbol, skip the sellability check. */
export const BASE_MAJORS: Record<string, { address: string; decimals: number }> = {
  ETH: { address: NATIVE, decimals: 18 },
  WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
  USDBC: { address: "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", decimals: 6 },
  DAI: { address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 },
  EURC: { address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", decimals: 6 },
  CBBTC: { address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8 },
  CBETH: { address: "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22", decimals: 18 },
  AERO: { address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", decimals: 18 },
  SOL: { address: "0x311935Cd80B76769bF2ecC9D8Ab7635b2139cf82", decimals: 9 },
};

/** One EVM chain this swap path quotes on. */
export interface SwapChain {
  /** EVM chain id: 8453 Base, 42161 Arbitrum, or an entry of evm-chains.ts. */
  id: number;
  /** "Base", "Arbitrum": used in messages. */
  name: string;
  /** "base", "arbitrum", "ethereum"…: the response's chain field and the log tag. */
  key: string;
  /**
   * LCX Liberty DEX quotes on this chain. Default true (Base, Arbitrum). false where LCX's router
   * and fee contract were not found at their Base addresses on-chain: 0x serves alone, and the
   * guard accepts only 0x's AllowanceHolder as a target.
   */
  lcx?: boolean;
  majors: Record<string, { address: string; decimals: number }>;
  /** How a symbol is shown when it differs from its key (USDBC → USDbC). */
  display?: Record<string, string>;
  /** Examples for error messages. */
  examples: string;
  client: () => PublicClient;
  /** Can the token be sold again (honeypot, blocked sell)? */
  canSell: (address: string) => Promise<{ canSell: boolean | null; riskLevel: string; reasons: unknown }>;
  /** Book quotes in the Base swap ledger (/stats). */
  book: boolean;
}

export const BASE_CHAIN: SwapChain = {
  id: 8453,
  name: "Base",
  key: "base",
  majors: BASE_MAJORS,
  display: { USDBC: "USDbC" },
  examples: "ETH, USDC, WETH, cbBTC, AERO…",
  client: () => createPublicClient({ chain: base, transport: baseTransport(8000) }) as PublicClient,
  canSell: async (address) => {
    const s = (await sellability({ address })) as { canSell?: boolean | null; riskLevel?: string; reasons?: unknown };
    return { canSell: s.canSell ?? null, riskLevel: s.riskLevel ?? "unknown", reasons: s.reasons ?? [] };
  },
  book: true,
};

/** The integrator fee, or null when off. Capped at 1%. */
export function baseSwapFee(): { recipient: string; bps: number } | null {
  const bps = Number(process.env.BASE_SWAP_FEE_BPS || 0);
  const recipient = (process.env.BASE_SWAP_FEE_RECIPIENT || process.env.PAY_TO_ADDRESS || "").trim();
  if (!Number.isInteger(bps) || bps <= 0 || !/^0x[0-9a-fA-F]{40}$/.test(recipient)) return null;
  return { recipient, bps: Math.min(bps, 100) };
}

/** Who serves the swap: 0x (the default), lcx or best. Anything but 0x needs LCX_API_KEY. */
export function baseSwapProvider(): "0x" | "lcx" | "best" {
  const p = (process.env.BASE_SWAP_PROVIDER || "").trim().toLowerCase();
  return process.env.LCX_API_KEY && (p === "lcx" || p === "best") ? p : "0x";
}

async function resolve(raw: string, what: string, chain: SwapChain): Promise<{ address: string; symbol: string; decimals: number; major: boolean }> {
  const q = (raw || "").trim();
  if (!q) throw new Error(`${what} is required: a symbol (${chain.examples}) or a ${chain.name} token address`);
  const show = (k: string) => chain.display?.[k] ?? k;
  const m = chain.majors[q.toUpperCase()];
  if (m) return { address: m.address, symbol: show(q.toUpperCase()), decimals: m.decimals, major: true };
  if (!/^0x[0-9a-fA-F]{40}$/.test(q)) throw new Error(`${what}: ${q} is not a known symbol or a 0x… token address`);
  const address = getAddress(q);
  const known = Object.entries(chain.majors).find(([, v]) => v.address.toLowerCase() === address.toLowerCase());
  if (known) return { address, symbol: show(known[0]), decimals: known[1].decimals, major: true };
  const client = chain.client();
  const [decimals, symbol] = await Promise.all([
    client.readContract({ address: address as Address, abi: erc20Abi, functionName: "decimals" }).catch(() => null),
    client.readContract({ address: address as Address, abi: erc20Abi, functionName: "symbol" }).catch(() => null),
  ]);
  if (decimals === null) throw new Error(`${what}: ${address} is not an ERC-20 on ${chain.name} (no decimals())`);
  return { address, symbol: symbol ?? address.slice(0, 8), decimals: Number(decimals), major: false };
}

export interface ZeroExQuote {
  liquidityAvailable?: boolean;
  buyAmount?: string;
  minBuyAmount?: string;
  sellAmount?: string;
  transaction?: { to: string; data: string; value?: string; gas?: string; gasPrice?: string };
  issues?: {
    allowance?: { actual: string; spender: string } | null;
    balance?: { token: string; actual: string; expected: string } | null;
    simulationIncomplete?: boolean;
  };
  fees?: { integratorFee?: { amount: string; token: string } | null; zeroExFee?: { amount: string; token: string } | null };
  route?: { fills?: { source: string; proportionBps: string }[] };
  totalNetworkFee?: string;
  message?: string;
  name?: string;
}

export async function baseSwap(params: Record<string, string>) {
  return swapOn(BASE_CHAIN, params);
}

/** The swap on one chain: 0x, LCX Liberty DEX or the better of the two (BASE_SWAP_PROVIDER). */
export async function swapOn(chain: SwapChain, params: Record<string, string>) {
  const key = process.env.ZEROX_API_KEY || "";
  const provider = chain.lcx === false ? "0x" : baseSwapProvider();
  if (!key && (provider !== "lcx" || !process.env.LCX_API_KEY?.trim())) {
    throw new Error(`${chain.name} swaps are not configured on this server (ZEROX_API_KEY) — not charged`);
  }
  const taker = (params.taker || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(taker)) throw new Error("taker is required: the 0x… wallet that will sign and send the swap");
  const slippage = params.slippage ? Number(params.slippage) : 100;
  if (!Number.isInteger(slippage) || slippage < 1 || slippage > 1000) throw new Error("slippage is in basis points: 1–1000 (default 100 = 1%)");

  const [sell, buy] = await Promise.all([resolve(params.sell || params.from, "sell", chain), resolve(params.buy || params.to, "buy", chain)]);
  if (sell.address.toLowerCase() === buy.address.toLowerCase()) throw new Error("sell and buy are the same token");
  let sellAmount: bigint;
  // viem rounds extra decimals; the guard then sees a different amount and STOPs a
  // paid call. Refuse it here instead, before any charge.
  const frac = /\.(\d+)$/.exec((params.amount || "").trim())?.[1]?.replace(/0+$/, "") ?? "";
  if (frac.length > sell.decimals) throw new Error(`amount has more than ${sell.decimals} decimals, the most ${sell.symbol} allows`);
  try {
    sellAmount = parseUnits((params.amount || "").trim(), sell.decimals);
  } catch {
    throw new Error(`amount must be a positive number of ${sell.symbol}, e.g. 100`);
  }
  if (sellAmount <= 0n) throw new Error(`amount must be a positive number of ${sell.symbol}, e.g. 100`);

  // Buying something that is not a major: can it be sold again?
  let safety: { canSell: boolean | null; riskLevel: string; reasons: unknown } | null = null;
  if (!buy.major) {
    safety = await chain.canSell(buy.address);
    if (safety.canSell === false && params.force !== "1") {
      throw new Error(`Refused: ${buy.symbol} (${buy.address}) cannot be sold again (honeypot or blocked sell) — not charged. Pass force=1 to quote anyway.`);
    }
  }

  const fee = baseSwapFee();
  const feeToken = sell.address !== NATIVE ? sell.address : buy.address;
  const qs = new URLSearchParams({
    chainId: String(chain.id),
    sellToken: sell.address,
    buyToken: buy.address,
    sellAmount: sellAmount.toString(),
    taker,
    slippageBps: String(slippage),
    ...(fee ? { swapFeeRecipient: fee.recipient, swapFeeBps: String(fee.bps), swapFeeToken: feeToken } : {}),
  });
  const quote0x = async (): Promise<ZeroExQuote> => {
    let res: Response;
    try {
      res = await fetch(`https://api.0x.org/swap/allowance-holder/quote?${qs}`, {
        headers: { "0x-api-key": key, "0x-version": "v2", accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("0x Swap API unreachable — not charged, retry shortly");
    }
    if (res.status >= 500 || res.status === 429) throw new Error(`0x Swap API unavailable (${res.status}) — not charged, retry shortly`);
    const q = (await res.json().catch(() => ({}))) as ZeroExQuote;
    if (!res.ok) throw new Error(`No swap: ${q.message || q.name || res.status} — not charged`);
    if (q.liquidityAvailable === false || !q.transaction || !q.buyAmount) {
      throw new Error(`No route: 0x found no liquidity for ${sell.symbol} → ${buy.symbol} at this size — not charged`);
    }
    return q;
  };

  // LCX Liberty DEX beside 0x. "lcx" asks 0x only if LCX fails; "best" and compare
  // ask both at once. Any LCX failure (no_route, insufficient_liquidity, a check in
  // base-swap-lcx.ts) leaves 0x serving; with 0x failing too, 0x's error stands.
  const compare = chain.lcx !== false && Boolean(process.env.LCX_API_KEY) && process.env.BASE_SWAP_COMPARE === "1";
  const failed = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));
  const lcxAsk =
    provider !== "0x" || compare
      ? lcxBaseQuote({
          key: process.env.LCX_API_KEY || "",
          sellToken: sell.address,
          buyToken: buy.address,
          sellAmount,
          taker,
          slippageBps: slippage,
          // LCX charges this recipient only once LCX has registered its fee on-chain; until then 0 bps.
          integrator: fee?.recipient ?? null,
          maxFeeBps: fee?.bps ?? 0,
          chainId: chain.id,
          ...(chain.key === "base" || chain.key === "arbitrum" ? {} : { client: chain.client, chainName: chain.name }),
        }).catch(failed)
      : null;
  const zxAsk = provider === "lcx" && !compare ? null : quote0x().catch(failed);
  const lcx = await lcxAsk;
  const zx = (await zxAsk) ?? (lcx instanceof Error ? await quote0x().catch(failed) : null);
  const lcxQ = lcx instanceof Error ? null : lcx;
  const zxQ = zx instanceof Error ? null : zx;
  // "best" compares what each provider guarantees: the minimum out its calldata enforces (0x
  // minBuyAmount, LCX's floor), net of that provider's fee. A headline buyAmount is not promised, so a
  // high headline over a loose floor does not win. Equal floors: the higher headline, then 0x.
  const big = (v: string | undefined) => (v && /^\d+$/.test(v) ? BigInt(v) : 0n);
  const lcxBeats0x = (l: ZeroExQuote, z: ZeroExQuote) => {
    const [lm, zm] = [big(l.minBuyAmount), big(z.minBuyAmount)];
    return lm !== zm ? lm > zm : big(l.buyAmount) > big(z.buyAmount);
  };
  const viaLcx = lcxQ !== null && (provider === "lcx" || (provider === "best" && (zxQ === null || lcxBeats0x(lcxQ, zxQ))));
  const feeBps = viaLcx ? (lcxQ?.feeBps ?? 0) : (fee?.bps ?? 0);
  if (compare) {
    const out = (r: ZeroExQuote | Error | null, bps: number) =>
      r === null ? null : r instanceof Error ? { error: r.message } : { buyAmount: r.buyAmount, minBuyAmount: r.minBuyAmount, feeBps: bps, fee: r.fees?.integratorFee?.amount ?? "0" };
    const vsBps = (a: bigint, b: bigint) => (lcxQ && zxQ && b > 0n ? Number(((a - b) * 10_000n) / b) : null);
    const diff = vsBps(big(lcxQ?.buyAmount), big(zxQ?.buyAmount));
    const minDiff = vsBps(big(lcxQ?.minBuyAmount), big(zxQ?.minBuyAmount));
    console.log(
      `[${chain.key === "base" ? "base-swap" : chain.key === "arbitrum" ? "arb-swap" : `${chain.key}-swap`}] compare ${JSON.stringify({ sell: sell.symbol, buy: buy.symbol, amount: formatUnits(sellAmount, sell.decimals), provider, served: viaLcx ? "lcx" : "0x", zeroEx: out(zx, fee?.bps ?? 0), lcx: out(lcx, lcxQ?.feeBps ?? 0), lcxVs0xBps: diff, lcxVs0xMinBps: minDiff })}`,
    );
  }
  const q = viaLcx ? lcxQ : zxQ;
  if (!q?.transaction || !q.buyAmount) throw zx; // 0x's own not-charged error

  const fmt = (raw: string | undefined, d: number) => (raw ? formatUnits(BigInt(raw), d) : null);
  // Book it for /stats — except the daily discovery probe, which quotes for a wallet it does not own,
  // and quotes that cannot be sent as they stand: a wallet short of funds, or one that must approve
  // first (the quote taken after the approval is the one that gets booked, so a swap counts once).
  if (chain.book && taker.toLowerCase() !== "0xd8da6bf26964af9d7eed9e03e53415d37aa96045" && !q.issues?.balance && !q.issues?.allowance) {
    // EURC excluded: it is a EUR stablecoin, and booking its amount as `usd`
    // overstated every EURC-sell quote in the ledger by the FX rate.
    const stable = /^(USDC|USDC\.E|USDBC|USDT|DAI)$/i.test(sell.symbol);
    await import("./near-swap-ledger")
      .then((m) =>
        m.recordBaseSwapQuote({
          t: new Date().toISOString(),
          chain: chain.key,
          sell: sell.symbol,
          buy: buy.symbol,
          amount: formatUnits(sellAmount, sell.decimals),
          usd: stable ? Number(formatUnits(sellAmount, sell.decimals)) : null,
          feeBps,
          provider: viaLcx ? "lcx" : "0x",
        }),
      )
      .catch(() => {});
  }
  // 0x takes the fee in feeToken; LCX in the token bought.
  const feeDec = feeToken === sell.address && !viaLcx ? sell.decimals : buy.decimals;
  const feeSym = feeToken === sell.address && !viaLcx ? sell.symbol : buy.symbol;
  const allowance = q.issues?.allowance ?? null;
  const short = q.issues?.balance ?? null;

  // Ethereum mainnet USDT reverts if approve(spender, amount) is called while current allowance > 0.
  let usdtExistingAllowance: bigint | null = null;
  if (allowance && chain.id === 1 && sell.address.toLowerCase() === ETH_MAINNET_USDT) {
    if (allowance.actual && /^\d+$/.test(allowance.actual)) {
      usdtExistingAllowance = BigInt(allowance.actual);
    } else {
      usdtExistingAllowance = await chain
        .client()
        .readContract({
          address: sell.address as Address,
          abi: erc20Abi,
          functionName: "allowance",
          args: [taker as Address, allowance.spender as Address],
        })
        .catch(() => null);
    }
  }
  const resetToZeroFirst = usdtExistingAllowance !== null && usdtExistingAllowance > 0n;

  const steps: string[] = [];
  if (short) steps.push(`Your wallet holds ${fmt(short.actual, sell.decimals)} ${sell.symbol}; the swap needs ${fmt(short.expected, sell.decimals)}. Top up first.`);
  if (allowance) {
    const spenderLabel = !viaLcx
      ? "0x's AllowanceHolder contract"
      : allowance.spender.toLowerCase() === FEE_CONTRACT.toLowerCase()
        ? "LCX Liberty DEX's fee contract, which swaps through its router"
        : "the LCX Liberty DEX router";
    if (resetToZeroFirst && usdtExistingAllowance !== null) {
      steps.push(
        `Reset USDT allowance to 0 first: Ethereum mainnet USDT reverts on approve(spender, amount) when current allowance (${fmt(usdtExistingAllowance.toString(), sell.decimals)} USDT) is non-zero — call approve(${allowance.spender}, 0) on USDT (${sell.address}) from ${taker} first.`,
      );
    }
    steps.push(
      `Approve once: call approve(${allowance.spender}, amount) on ${sell.symbol} (${sell.address}) from ${taker}. The spender is ${spenderLabel}.`,
    );
  }
  steps.push(`Send the transaction below from ${taker} on ${chain.name} (chainId ${chain.id}). It reverts, costing only gas, if the price moves beyond ${slippage / 100}%.`);

  return {
    chain: chain.key,
    checkedAt: new Date().toISOString(),
    router: viaLcx ? "LCX Liberty DEX router" : "0x Swap API (AllowanceHolder)",
    sell: { symbol: sell.symbol, address: sell.address, amount: formatUnits(sellAmount, sell.decimals), amountBaseUnits: sellAmount.toString() },
    buy: {
      symbol: buy.symbol,
      address: buy.address,
      amount: fmt(q.buyAmount, buy.decimals),
      minAmount: fmt(q.minBuyAmount, buy.decimals),
      // Base units, for safe-swap's guard to hold the calldata's floor to the quote and the slippage.
      amountBaseUnits: q.buyAmount ?? null,
      minAmountBaseUnits: q.minBuyAmount ?? null,
    },
    slippageBps: slippage,
    route: (q.route?.fills ?? []).map((f) => ({ source: f.source, sharePct: Number(f.proportionBps) / 100 })),
    fees: {
      integratorFeeBps: feeBps,
      integratorFee: q.fees?.integratorFee ? `${fmt(q.fees.integratorFee.amount, feeDec)} ${feeSym}` : null,
      zeroExFee: q.fees?.zeroExFee ? `${fmt(q.fees.zeroExFee.amount, q.fees.zeroExFee.token.toLowerCase() === buy.address.toLowerCase() ? buy.decimals : sell.decimals)} ${q.fees.zeroExFee.token.toLowerCase() === buy.address.toLowerCase() ? buy.symbol : sell.symbol}` : null,
      networkFeeEth: q.totalNetworkFee ? formatUnits(BigInt(q.totalNetworkFee), 18) : null,
    },
    needsApproval: allowance
      ? {
          token: sell.address,
          spender: allowance.spender,
          approveTransaction: {
            chainId: chain.id,
            from: taker,
            to: sell.address,
            // Attach our ERC-8021 Builder Code on Base approvals too so Base's Builder Leaderboard
            // attributes both the approval and the swap; keep L1 (chainId 1) strict 68-byte ABI calldata.
            data:
              chain.id === 8453
                ? withBuilderCode(encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [allowance.spender as Address, sellAmount] }))
                : encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [allowance.spender as Address, sellAmount] }),
            value: "0",
          },
          ...(resetToZeroFirst && usdtExistingAllowance !== null
            ? {
                currentAllowance: usdtExistingAllowance.toString(),
                resetToZeroFirst: true,
                resetTransaction: {
                  chainId: chain.id,
                  from: taker,
                  to: sell.address,
                  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [allowance.spender as Address, 0n] }),
                  value: "0",
                },
              }
            : {}),
        }
      : null,
    insufficientBalance: Boolean(short),
    tokenSafety: safety,
    transaction: {
      chainId: chain.id,
      from: taker,
      to: q.transaction.to,
      // Our ERC-8021 Builder Code, so Base credits the swap to this app. The guards strip it first.
      data: withBuilderCode(q.transaction.data),
      value: q.transaction.value ?? "0",
      gas: q.transaction.gas ?? null,
    },
    steps,
    note: "Quotes expire quickly — send within about a minute, or ask again.",
  };
}
