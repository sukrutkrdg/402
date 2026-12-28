/**
 * Shared x402 Bazaar HTTP client for Coinbase AgentKit & ElizaOS plugins.
 *
 * Payment precedence:
 *   1. Prepaid credit token (`x-credit-token: ck_...`) — one header, 0 gas, 0 per-call signatures.
 *   2. Per-call x402 USDC payment signed by the agent's own wallet (echoing Base Builder Code `bc_pa0gqlv1`).
 *   3. Free daily trial (`x-402-free: 1`).
 *
 * Non-custodial: swap funds never pass through x402 Bazaar servers.
 */

export const DEFAULT_BASE_URL = "https://402.com.tr";
/** Base Builder Code (ERC-8021) echoed on wallet payments so settlements are attributed on Base. */
export const BUILDER_CODE = "bc_pa0gqlv1";

export interface TypedDataSigner {
  address: `0x${string}`;
  signTypedData: (typedData: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<`0x${string}`>;
}

export interface BazaarClientOptions {
  baseUrl?: string;
  /** Prepaid credit token (ck_...) — fund once on Base, Ethereum USDC/USDT, or NEAR. */
  creditToken?: string;
  /** Pay per call from this wallet over x402 when there is no credit token. */
  signer?: TypedDataSigner;
}

export class BazaarClient {
  readonly baseUrl: string;
  private payingFetch: typeof fetch | null = null;

  constructor(private opts: BazaarClientOptions = {}) {
    this.baseUrl = (opts.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  }

  private async pay(): Promise<typeof fetch> {
    if (this.payingFetch) return this.payingFetch;
    const [{ x402Client, wrapFetchWithPayment }, { ExactEvmScheme }, { BuilderCodeClientExtension }] = await Promise.all([
      import("@x402/fetch"),
      import("@x402/evm/exact/client"),
      import("@x402/extensions/builder-code"),
    ]);
    const client = new x402Client();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client.register("eip155:8453", new ExactEvmScheme(this.opts.signer as any));
    client.registerExtension(new BuilderCodeClientExtension(BUILDER_CODE));
    this.payingFetch = wrapFetchWithPayment(fetch, client) as typeof fetch;
    return this.payingFetch;
  }

  /** Call a paid endpoint: GET /api/x402/<service>?<params>. Returns the `data` payload. */
  async call<T = Record<string, unknown>>(service: string, params: Record<string, string | number | undefined>): Promise<T> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    const url = `${this.baseUrl}/api/x402/${encodeURIComponent(service)}?${qs}`;
    let res: Response;
    if (this.opts.creditToken) {
      res = await fetch(url, { headers: { "x-credit-token": this.opts.creditToken } });
    } else if (this.opts.signer) {
      res = await (await this.pay())(url);
    } else {
      res = await fetch(url, { headers: { "x-402-free": "1" } });
    }
    const body = (await res.json().catch(() => ({}))) as { data?: T; error?: string; preview?: boolean; unlock?: string };
    if (!res.ok) throw new Error(body.error || `${service} answered ${res.status}`);
    if (body.preview) throw new Error(body.unlock || `${service}: free call used — set a credit token or a wallet to pay`);
    return (body.data ?? body) as T;
  }
}

export function baseOriginToken(assetId: string): { native: true } | { native: false; address: `0x${string}` } | null {
  if (/^nep141:base\.omft\.near$/i.test(assetId)) return { native: true };
  const m = /^nep141:base-(0x[0-9a-fA-F]{40})\.omft\.near$/.exec(assetId);
  return m ? { native: false, address: m[1] as `0x${string}` } : null;
}

export interface BaseSwapQuote {
  router?: string;
  sell: { symbol: string; address: string; amount: string; amountBaseUnits: string };
  buy: { symbol: string; address?: string; amount: string | null; minAmount: string | null };
  route: { source: string; sharePct: number }[];
  fees: Record<string, unknown>;
  needsApproval: {
    token: string;
    spender: string;
    resetToZeroFirst?: boolean;
    resetTransaction?: { to: string; data: string; value?: string };
    approveTransaction?: { to: string; data: string; value?: string };
  } | null;
  insufficientBalance: boolean;
  transaction: { chainId?: number; to: string; data: string; value: string; gas: string | null };
}

export interface SafeSwapOutcome {
  decision: "GO" | "STOP";
  reason: string;
  quote?: BaseSwapQuote;
  transaction: { chainId?: number; from?: string; to: string; data: string; value: string; gas: string | null } | null;
}

export interface NearSwapQuote {
  from: { assetId: string; symbol: string; chain: string };
  to: { assetId: string; symbol: string; chain: string };
  deposit: { address: string; memo: string | null; chain: string; asset: string; amount: string; amountBaseUnits: string; sendBefore: string };
  amountOut: string;
  minAmountOut: string;
  next: string[];
}

export const ALLOWANCE_HOLDER = "0x0000000000001ff3684f28c67538d4d072c22734";
export const KNOWN_SWAP_TARGETS = new Set([
  ALLOWANCE_HOLDER,
  "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0",
  "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce",
]);
const NATIVE_ETH = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export function assertSafeBaseSwap(q: BaseSwapQuote, requestedAmount: string): void {
  const to = q.transaction.to.toLowerCase();
  if (!KNOWN_SWAP_TARGETS.has(to)) throw new Error(`refusing: swap transaction targets unknown contract ${q.transaction.to}`);
  if (q.needsApproval && !KNOWN_SWAP_TARGETS.has(q.needsApproval.spender.toLowerCase()))
    throw new Error(`refusing: approval spender ${q.needsApproval.spender} is not a known swap contract`);
  if (q.needsApproval && q.needsApproval.token.toLowerCase() !== q.sell.address.toLowerCase())
    throw new Error("refusing: approval is for a different token than the one sold");
  const value = BigInt(q.transaction.value || "0");
  const sellingEth = q.sell.address.toLowerCase() === NATIVE_ETH;
  if (!sellingEth && value !== 0n) throw new Error("refusing: an ERC-20 sell must not send ETH");
  if (sellingEth && value !== BigInt(q.sell.amountBaseUnits)) throw new Error("refusing: ETH sent does not match the amount sold");
  if (!sameAmount(q.sell.amount, requestedAmount)) throw new Error(`refusing: quote sells ${q.sell.amount}, not the ${requestedAmount} requested`);
}

export function assertSafeDeposit(q: NearSwapQuote, requestedAmount: string): void {
  if (!sameAmount(q.deposit.amount, requestedAmount)) throw new Error(`refusing: deposit is ${q.deposit.amount}, not the ${requestedAmount} requested`);
}

function sameAmount(a: string, b: string): boolean {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= Math.max(1e-9, Math.abs(y) * 1e-9);
}
