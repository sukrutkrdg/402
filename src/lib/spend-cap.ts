/**
 * The largest single payment a standard x402 client signs unless it is told
 * otherwise. Since @x402/core 2.23 (August 2026) a client refuses anything above
 * $1 before it even asks the wallet.
 *
 * We took that version on 2026-11-19 and did not notice that it also applied to
 * our own credits page: from then on every pack above $1 failed there. Anything
 * we sell above this needs the buyer's client to allow it.
 */
export const DEFAULT_CLIENT_CAP_USD = 1;

interface CapSetter {
  setSpendControls(controls: { maxAmountPerPayment: string }): unknown;
}

/**
 * Let this client sign one payment up to the price the buyer was shown, and not
 * a cent more. Only raises the limit: a cheaper purchase keeps the default.
 */
export function allowPrice(client: CapSetter, shownUsd: number | undefined): void {
  if (shownUsd === undefined || !Number.isFinite(shownUsd) || shownUsd <= DEFAULT_CLIENT_CAP_USD) return;
  client.setSpendControls({ maxAmountPerPayment: `$${shownUsd}` });
}

/** For buyers who pay from their own code: what to do before a payment above the default limit. */
export function spendCapHint(priceUsd: number): string | null {
  if (!(priceUsd > DEFAULT_CLIENT_CAP_USD)) return null;
  return `Standard x402 clients refuse a single payment above $${DEFAULT_CLIENT_CAP_USD}. Before paying this $${priceUsd} pack raise that limit: client.setSpendControls({ maxAmountPerPayment: "$${priceUsd}" }). Or take tier=1 or tier=0.25, which need no change.`;
}
