/**
 * Bridge route — the safe way to move an agent's funds across chains.
 *
 * Agents increasingly hold and spend across chains, and bridging is the step
 * where they get it most wrong: wrong route, a bridge nobody should trust, fees
 * that eat the transfer, or a tx built blind. This returns the best route for a
 * cross-chain transfer via the LiFi aggregator (which routes across the major
 * bridges), with the numbers that decide whether to send: output amount, which
 * bridge, estimated time, and gas + bridge fees in USD — plus the ready-to-send
 * transaction. We never hold funds or keys.
 *
 * Honest about the source: this is a LiFi quote, so the route and amounts are an
 * estimate at this moment — re-quote with your own sender address immediately
 * before executing, and treat the named bridge as the trust decision it is. A
 * failed upstream is surfaced, never returned as "no route".
 */

import "server-only";
import { withBuilderCode } from "./builder-attribution";

const LIFI = "https://li.quest/v1/quote";
/**
 * LiFi's Diamond: the one contract a bridge transaction from us may target, and
 * the only approval spender. Same address on most chains; Linea, Unichain and
 * Berachain have their own (li.quest/v1/chains diamondAddress, read 2026-12-23).
 */
export const LIFI_DIAMOND = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae";
const LIFI_DIAMOND_ON: Record<number, string> = {
  59144: "0xde1e598b81620773454588b85d6b5d4eec32573e",
  130: "0x864b314d4c5a0399368609581d3e8933a63b9232",
  80094: "0xf909c4ae16622898b885b89d7f839e0244851c66",
};
export function lifiDiamondOn(chainId: number): string {
  return LIFI_DIAMOND_ON[chainId] ?? LIFI_DIAMOND;
}

export interface BridgeQuote {
  action?: { fromToken?: { address?: string }; fromAmount?: string; fromAddress?: string; toAddress?: string };
  estimate?: { approvalAddress?: string };
  transactionRequest?: { to?: string; from?: string; data?: string; value?: string; chainId?: number };
}
export interface BridgeCheck {
  rule: string;
  ok: boolean;
  detail: string;
}

/**
 * Pure: guard the LiFi bridge transaction before we hand it out. It used to be
 * returned as LiFi sent it, with no check on where it goes, who receives, how
 * much or what to approve (audit 2026-12-23).
 */
export function guardBridgeTransaction(q: BridgeQuote, want: { fromChain: number; fromAmount: string; sender: string }): BridgeCheck[] {
  const tx = q.transactionRequest ?? {};
  const lc = (s?: string) => (s ?? "").toLowerCase();
  const sender = lc(want.sender);
  const native = /^0x(0{40}|e{40})$/.test(lc(q.action?.fromToken?.address));
  const diamond = lifiDiamondOn(want.fromChain);
  let value = -1n;
  try {
    value = BigInt(tx.value ?? "0");
  } catch {
    value = -1n;
  }
  return [
    { rule: "known bridge contract (LiFi Diamond)", ok: lc(tx.to) === diamond, detail: `transaction targets ${tx.to ?? "nothing"}` },
    { rule: "source chain", ok: Number(tx.chainId ?? want.fromChain) === want.fromChain, detail: `chainId ${tx.chainId ?? "?"}` },
    { rule: "sent from your wallet", ok: !tx.from || lc(tx.from) === sender, detail: `from ${tx.from ?? "?"}` },
    {
      rule: "delivers to your own address",
      ok: lc(q.action?.toAddress) === sender && lc(tx.data).includes(sender.slice(2)),
      detail: `receiver ${q.action?.toAddress ?? "unknown"}`,
    },
    { rule: "sends exactly the amount asked", ok: q.action?.fromAmount === want.fromAmount, detail: `sends ${q.action?.fromAmount ?? "?"} base units` },
    native
      ? { rule: "sends exactly the native coin bridged", ok: value.toString() === want.fromAmount, detail: `value ${value} wei` }
      : { rule: "no native coin sent with a token bridge", ok: value === 0n, detail: `value ${tx.value ?? "0"} wei` },
    ...(native
      ? []
      : [{ rule: "approval only for the bridge contract", ok: lc(q.estimate?.approvalAddress) === diamond, detail: `approval spender ${q.estimate?.approvalAddress ?? "none given"}` }]),
  ];
}

/** Chains an agent is likely to bridge between, name → id. Numeric ids pass through. */
export const CHAINS: Record<string, number> = {
  ethereum: 1, eth: 1, mainnet: 1, base: 8453, arbitrum: 42161, arb: 42161, optimism: 10, op: 10, polygon: 137, matic: 137,
  bsc: 56, bnb: 56, avalanche: 43114, avax: 43114, linea: 59144, unichain: 130, sonic: 146, scroll: 534352,
  berachain: 80094, bera: 80094, worldchain: 480, world: 480,
};
const CHAIN_NAMES = "base, arbitrum, ethereum, optimism, bsc, polygon, avalanche, linea, unichain, sonic, scroll, berachain, worldchain";
/** The symbols worth bridging by name. Raw addresses need amountUnits. */
const SYMBOLS = new Set(["USDC", "USDT", "ETH", "WETH", "DAI"]);

/**
 * A symbol's decimals ON THE SOURCE CHAIN, from LiFi's token list. They differ by
 * chain (USDC and USDT are 18 on BNB Chain, 6 elsewhere), so a fixed table would
 * quote 10^12 times the amount asked on one chain or the other.
 */
async function decimalsOn(chain: number, symbol: string): Promise<number> {
  let res: Response;
  try {
    res = await fetch(`https://li.quest/v1/token?chain=${chain}&token=${encodeURIComponent(symbol)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  } catch {
    throw new Error("Bridge router unreachable (LiFi) — not charged, retry shortly.");
  }
  const t = (await res.json().catch(() => ({}))) as { decimals?: number; symbol?: string };
  if (res.status >= 500) throw new Error(`Bridge router unavailable (LiFi ${res.status}) — not charged, retry shortly.`);
  if (!res.ok || typeof t.decimals !== "number") throw new Error(`${symbol} is not a token LiFi knows on chain ${chain}. Pass a 0x address + amountUnits instead.`);
  return t.decimals;
}

function chainId(raw: string, label: string): number {
  const s = (raw || "").trim().toLowerCase();
  if (!s) throw new Error(`${label} chain is required (e.g. ${CHAIN_NAMES})`);
  if (/^\d+$/.test(s)) return Number(s);
  const id = CHAINS[s];
  if (!id) throw new Error(`Unknown ${label} chain "${raw}". Use ${CHAIN_NAMES}, or a numeric chain id.`);
  return id;
}

export async function bridgeRoute(params: Record<string, string>) {
  const fromChain = chainId(params.from || params.fromChain || "", "from");
  const toChain = chainId(params.to || params.toChain || "", "to");
  if (fromChain === toChain) throw new Error("from and to are the same chain — nothing to bridge.");

  const tokenRaw = (params.token || "USDC").trim();
  const isAddr = /^0x[0-9a-fA-F]{40}$/.test(tokenRaw);
  const symbol = isAddr ? null : tokenRaw.toUpperCase();

  // Convert the human amount to base units. Symbols use the known-decimals map;
  // a raw address requires amountUnits (we don't guess an unknown token's decimals).
  let fromAmount: string;
  if (isAddr) {
    fromAmount = (params.amountUnits || "").trim();
    if (!/^\d+$/.test(fromAmount)) throw new Error("For a raw token address, pass amountUnits (smallest units, integer). For USDC/USDT/ETH/WETH/DAI use amount + the symbol.");
  } else {
    if (!SYMBOLS.has(symbol as string)) throw new Error(`Unsupported symbol "${tokenRaw}". Supported: ${[...SYMBOLS].join(", ")}, or pass a 0x address + amountUnits.`);
    const amt = (params.amount || "").trim();
    if (!/^\d*\.?\d+$/.test(amt)) throw new Error("Provide amount (e.g. 100) of the token to bridge.");
    const dec = await decimalsOn(fromChain, symbol as string);
    if ((amt.split(".")[1] ?? "").replace(/0+$/, "").length > dec) throw new Error(`amount has more than ${dec} decimals, the most ${symbol} allows on this chain.`);
    const [whole, frac = ""] = amt.split(".");
    fromAmount = (BigInt(whole || "0") * 10n ** BigInt(dec) + BigInt((frac + "0".repeat(dec)).slice(0, dec) || "0")).toString();
  }

  const fromToken = isAddr ? tokenRaw : (symbol as string);
  // Same asset both sides by default, but only by SYMBOL: a raw address is a different
  // (or attacker-deployable) contract on the destination chain.
  const toToken = (params.toToken || (isAddr ? "" : fromToken)).trim();
  if (!toToken) throw new Error("toToken is required when the token is given as an address — the same address on another chain is a different contract");
  const fromAddress = /^0x[0-9a-fA-F]{40}$/.test((params.fromAddress || params.from_addr || "").trim())
    ? (params.fromAddress || params.from_addr).trim()
    : "0x0000000000000000000000000000000000000001"; // placeholder → quote only; re-quote to execute

  const qs = new URLSearchParams({ fromChain: String(fromChain), toChain: String(toChain), fromToken, toToken, fromAmount, fromAddress });
  let res: Response;
  try {
    res = await fetch(`${LIFI}?${qs}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error("Bridge router unreachable (LiFi) — not charged, retry shortly.");
  }
  const body = (await res.json().catch(() => ({}))) as {
    message?: string; tool?: string;
    action?: { fromToken?: { symbol?: string; decimals?: number; address?: string }; toToken?: { symbol?: string; decimals?: number }; fromAmount?: string; fromAddress?: string; toAddress?: string };
    estimate?: { approvalAddress?: string; toAmount?: string; executionDuration?: number; fromAmountUSD?: string; toAmountUSD?: string; gasCosts?: Array<{ amountUSD?: string }>; feeCosts?: Array<{ amountUSD?: string }> };
    transactionRequest?: { to?: string; from?: string; data?: string; value?: string; chainId?: number; gasLimit?: string };
  };
  if (!res.ok || !body.estimate) {
    throw new Error(`No bridge route: ${body.message || `LiFi ${res.status}`}${res.status >= 500 ? " — retry shortly" : ""}`);
  }

  const e = body.estimate;
  // LiFi names the output token decimals; without them the amount is unknown, never guessed.
  const toDec = body.action?.toToken?.decimals;
  const toAmountHuman = e.toAmount && typeof toDec === "number" ? Number(BigInt(e.toAmount) * 1_000_000n / 10n ** BigInt(toDec)) / 1_000_000 : null;
  const sumUsd = (arr?: Array<{ amountUSD?: string }>) => (arr ?? []).reduce((s, x) => s + (Number(x.amountUSD) || 0), 0);
  const gasUsd = +sumUsd(e.gasCosts).toFixed(4);
  const feeUsd = +sumUsd(e.feeCosts).toFixed(4);
  const hasRealSender = fromAddress !== "0x0000000000000000000000000000000000000001";
  const guard = hasRealSender && body.transactionRequest ? guardBridgeTransaction(body, { fromChain, fromAmount, sender: fromAddress }) : null;
  const failed = guard ? guard.filter((c) => !c.ok) : [];
  const safeTx = guard !== null && failed.length === 0;
  const nativeIn = /^0x(0{40}|e{40})$/i.test(body.action?.fromToken?.address ?? "");

  return {
    from: { chain: fromChain, token: body.action?.fromToken?.symbol ?? fromToken },
    to: { chain: toChain, token: body.action?.toToken?.symbol ?? toToken },
    bridge: body.tool ?? null,
    receiveEstimate: toAmountHuman,
    receiveUsd: e.toAmountUSD ? Number(e.toAmountUSD) : null,
    sendUsd: e.fromAmountUSD ? Number(e.fromAmountUSD) : null,
    estTimeMinutes: e.executionDuration != null ? Math.round(e.executionDuration / 60) : null,
    cost: { gasUsd, bridgeFeeUsd: feeUsd, totalUsd: +(gasUsd + feeUsd).toFixed(4) },
    guard,
    // Handed out only when every guard rule held; the Builder Code goes only on a tx to the LiFi Diamond.
    transaction: safeTx && body.transactionRequest
      ? { chainId: body.transactionRequest.chainId ?? fromChain, to: body.transactionRequest.to, data: body.transactionRequest.data ? withBuilderCode(body.transactionRequest.data) : body.transactionRequest.data, value: body.transactionRequest.value ?? "0", gas: body.transactionRequest.gasLimit ?? null }
      : null,
    needsApproval: safeTx && !nativeIn ? { token: body.action?.fromToken?.address ?? fromToken, spender: lifiDiamondOn(fromChain), amountBaseUnits: fromAmount } : null,
    steps: [
      !hasRealSender
        ? `Re-run with fromAddress=<your wallet> to get the ready-to-send transaction — this quote used a placeholder sender.`
        : !safeTx
          ? `No transaction returned: the route failed the guard (${failed.map((c) => `${c.rule}: ${c.detail}`).join("; ") || "no transaction from the router"}). Do not build one yourself from this quote.`
          : `${nativeIn ? "" : `First approve exactly ${fromAmount} base units to the LiFi Diamond (${lifiDiamondOn(fromChain)}) — never to any other address. `}Then send the transaction below from ${fromAddress} on chain ${fromChain}. It routes through ${body.tool ?? "the bridge"} and delivers to the same address on chain ${toChain}.`,
      "Re-quote immediately before executing: routes, output and fees move continuously.",
      `Trust check: this routes through "${body.tool ?? "?"}". Bridging is only as safe as the bridge — confirm you are willing to use it for this size.`,
    ],
    note: "Best cross-chain route via the LiFi aggregator (routes across the major bridges): output, time, gas + bridge fees, and the ready-to-send tx. A quote, not a guarantee — re-quote with your own sender before executing. We never hold funds or keys. Not financial advice.",
    checkedAt: new Date().toISOString(),
  };
}
