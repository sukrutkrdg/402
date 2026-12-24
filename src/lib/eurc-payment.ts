/**
 * EURC on Base as a second payment asset — a prototype behind ACCEPT_EURC=1, OFF by default.
 *
 * The CDP facilitator settles any EIP-3009 token, and EURC (Circle, MiCA-compliant) is one:
 * EIP-712 domain name "EURC", version "2" (read on-chain 2026-12-24). The risk is the one
 * config.ts records for Polygon: a second `accepts` entry can make a routing client skip the
 * resource. So it stays off until that is tested with a real client; with the flag off the
 * challenge is byte-for-byte unchanged.
 *
 * The price is the USD price converted at the ECB EUR/USD rate, rounded UP to the next
 * EURC base unit, so an EURC payer never pays less than the USDC price.
 */
import "server-only";

export const EURC_BASE = "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42";

export const eurcEnabled = () => process.env.ACCEPT_EURC === "1";

let rate: { at: number; eurUsd: number } | null = null;

/** ECB EUR/USD (frankfurter.app), cached 1 h per instance; null when unreadable. */
export async function eurUsdRate(): Promise<number | null> {
  if (rate && Date.now() - rate.at < 3_600_000) return rate.eurUsd;
  try {
    const r = await fetch("https://api.frankfurter.app/latest?from=EUR&to=USD", { signal: AbortSignal.timeout(4000) });
    const j = (await r.json()) as { rates?: { USD?: number } };
    const v = j.rates?.USD;
    // Plausible EUR/USD only, and no jump of more than 5% from the last good rate:
    // a bad feed value would otherwise misprice every EURC payment for an hour (audit 2026-12-24).
    const prev = rate?.eurUsd;
    if (typeof v === "number" && v > 0.9 && v < 1.4 && (prev === undefined || Math.abs(v / prev - 1) <= 0.05)) {
      rate = { at: Date.now(), eurUsd: v };
      return v;
    }
  } catch {
    /* fall through */
  }
  return rate?.eurUsd ?? null;
}

/** Pure: a "$0.03"-style USD price as an EURC AssetAmount, rounded up. null when it cannot be priced. */
export function eurcAmount(usdPrice: string | number, eurUsd: number | null): { asset: string; amount: string; extra: { name: string; version: string } } | null {
  const usd = Number(String(usdPrice).replace(/^\$/, ""));
  if (!Number.isFinite(usd) || usd <= 0 || !eurUsd || eurUsd <= 0) return null;
  const units = Math.ceil((usd / eurUsd) * 1e6 - 1e-9);
  return { asset: EURC_BASE, amount: String(units), extra: { name: "EURC", version: "2" } };
}
