/**
 * An independent price check for an EVM swap quote.
 *
 * The transaction guard holds the route to its OWN quote: exact amount, payout
 * to the taker, minimum out within slippage. None of that notices a quote that
 * is honest about a bad price — a thin pool, a route through a drained pair —
 * because slippage is measured against the quote, not against the market. This
 * prices both sides with DexScreener (a source the router does not control) and
 * measures what the swap loses in USD.
 *
 * Fail-open by design: a token DexScreener cannot price (new, or only in tiny
 * pools) passes with a note, because the verdict already judges liquidity and a
 * hard STOP here would refuse most new tokens. A priced loss above the limit is
 * a STOP.
 */
import "server-only";

export interface ImpactCheck {
  rule: string;
  ok: boolean;
  detail: string;
}

/** Ignore pairs thinner than this: their priceUsd is easy to move. */
const MIN_PAIR_LIQUIDITY_USD = 10_000;
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

interface Pair {
  chainId?: string;
  baseToken?: { address?: string };
  quoteToken?: { address?: string };
  priceUsd?: string;
  priceNative?: string;
  liquidity?: { usd?: number };
}

/** USD price of each token on `chainId`, from its deepest DexScreener pair. Missing = unpriced. */
export async function dexUsdPrices(chainId: string, tokens: string[]): Promise<Map<string, number>> {
  const want = [...new Set(tokens.map((t) => t.toLowerCase()))];
  const out = new Map<string, number>();
  let pairs: Pair[] = [];
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/${chainId}/${want.join(",")}`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return out;
    const j = (await res.json()) as unknown;
    pairs = Array.isArray(j) ? (j as Pair[]) : [];
  } catch {
    return out;
  }
  for (const token of want) {
    let best: { liq: number; price: number } | null = null;
    for (const p of pairs) {
      if (p.chainId && p.chainId !== chainId) continue;
      const liq = p.liquidity?.usd ?? 0;
      if (liq < MIN_PAIR_LIQUIDITY_USD) continue;
      const baseUsd = Number(p.priceUsd);
      let price = NaN;
      if (p.baseToken?.address?.toLowerCase() === token) price = baseUsd;
      else if (p.quoteToken?.address?.toLowerCase() === token) {
        const native = Number(p.priceNative);
        price = native > 0 ? baseUsd / native : NaN;
      }
      if (Number.isFinite(price) && price > 0 && (!best || liq > best.liq)) best = { liq, price };
    }
    if (best) out.set(token, best.price);
  }
  return out;
}

/**
 * Hold the quote to the market: the USD value out must be within `maxLossPct`
 * of the USD value in. `weth` stands in for the native coin when pricing.
 */
export async function priceImpactCheck(args: {
  chainId: string;
  weth: string;
  sell: { address: string; amount: string };
  buy: { address: string; amount: string | null };
  maxLossPct: number;
  /**
   * The chain's USD stablecoins, priced at $1. One broken pool can misprice a
   * stable: on 2026-12-24 Linea's deepest USDC pair (USDC/USDT, $344K) read
   * USDC = $2.63, so a fair 10 USDC -> WBTC swap showed -63% and was refused.
   * A stable that has really depegged only makes this check stricter.
   */
  usdStables?: string[];
}): Promise<ImpactCheck> {
  const rule = `price within ${args.maxLossPct}% of the market (independent of the router)`;
  const norm = (a: string) => (a.toLowerCase() === NATIVE ? args.weth.toLowerCase() : a.toLowerCase());
  const sellAddr = norm(args.sell.address);
  const buyAddr = norm(args.buy.address);
  const sellAmt = Number(args.sell.amount);
  const buyAmt = Number(args.buy.amount);
  if (!(sellAmt > 0) || !(buyAmt > 0)) return { rule, ok: true, detail: "not checked: the quote has no amounts to compare" };
  if (sellAddr === buyAddr) return { rule, ok: true, detail: "not checked: wrap/unwrap" };

  const stables = new Set((args.usdStables ?? []).map((a) => a.toLowerCase()));
  const prices = await dexUsdPrices(args.chainId, [sellAddr, buyAddr].filter((a) => !stables.has(a)));
  const pIn = stables.has(sellAddr) ? 1 : prices.get(sellAddr);
  const pOut = stables.has(buyAddr) ? 1 : prices.get(buyAddr);
  if (!pIn || !pOut) {
    return { rule, ok: true, detail: "not checked: no market price with enough liquidity for one side (the verdict judges liquidity)" };
  }
  const usdIn = sellAmt * pIn;
  const usdOut = buyAmt * pOut;
  const lossPct = (1 - usdOut / usdIn) * 100;
  const shown = `$${usdIn.toFixed(2)} in → $${usdOut.toFixed(2)} out (${lossPct >= 0 ? "-" : "+"}${Math.abs(lossPct).toFixed(2)}% vs DexScreener prices)`;
  return { rule, ok: lossPct <= args.maxLossPct, detail: shown };
}
