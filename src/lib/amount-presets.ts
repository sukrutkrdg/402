import { formatUnits, parseUnits } from "viem";

/** Share of the spendable balance each preset button picks. */
export const PRESETS = [25, 50, 75, 100] as const;

/** Native coin kept back for gas when a preset spends the chain's own coin. */
const GAS_RESERVE: Record<string, string> = { ETH: "0.0005", ETH_L1: "0.003", BNB: "0.0005", POL: "0.2", AVAX: "0.01", S: "0.2", BERA: "0.01" };

/** Gas reserve, in base units, for paying with `sym` on `chainId` (0 for a token: gas is paid in the coin). */
export function gasReserve(isNative: boolean, sym: string, chainId: number | undefined, decimals: number): bigint {
  if (!isNative) return 0n;
  const key = sym === "ETH" && chainId === 1 ? "ETH_L1" : sym;
  return parseUnits(GAS_RESERVE[key] ?? "0.001", decimals);
}

/**
 * The amount a preset picks, as a decimal string: pct% of (balance − reserve),
 * rounded DOWN to at most `maxFrac` decimals so it never exceeds the balance.
 * Null when nothing is spendable.
 */
export function presetAmount(balance: bigint, reserve: bigint, pct: number, decimals: number, maxFrac = 8): string | null {
  const spendable = balance > reserve ? balance - reserve : 0n;
  const units = (spendable * BigInt(Math.round(pct))) / 100n;
  const keep = Math.min(decimals, maxFrac);
  const step = 10n ** BigInt(decimals - keep);
  const down = (units / step) * step;
  if (down <= 0n) return null;
  const s = formatUnits(down, decimals);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}
