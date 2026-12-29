/** Shape of one /wallet-check answer, shared by the server and the page. */
export type CheckStatus = "high" | "review" | "ok" | "unknown";

export interface WalletCheckItem {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
}

export interface Grant {
  kind: string;
  asset: string;
  assetUrl: string | null;
  spender: string;
  spenderLabel: string | null;
  spenderUrl: string;
  amount: string;
  held: string | null;
  usdAtRisk: number | null;
  level: "high" | "review";
  why: string;
  revoke: { text: string; url?: string; command?: string };
}

export interface WalletCheck {
  chain: "base" | "solana";
  wallet: string;
  verdict: "action_required" | "review" | "clean" | "unknown";
  checks: WalletCheckItem[];
  grants: Grant[];
  /** Grants found but not listed. */
  omitted: number;
  usdAtRisk: number | null;
  checkedAt: string;
}
