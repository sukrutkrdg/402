/**
 * Central configuration for the x402 Bazaar.
 *
 * Everything is driven by environment variables so the same code runs the
 * seller, the buyer and the attribution dashboard. See `.env.example`.
 */

import { OKX_SELLER_WALLET } from "./okx-wallet";
import type { Network } from "@x402/core/types";

/** Base mainnet. x402 networks are CAIP-2 ids: `eip155:<chainId>`. */
export const NETWORK: Network = "eip155:8453";
export const CHAIN_ID = 8453;

/**
 * Additional networks we will also accept payment on. Currently none.
 *
 * Polygon was here from 2026-08-30 as the cheapest possible test of whether
 * multi-chain acceptance changes anything: same scheme, same payTo, no new
 * dependency. It is removed on 2026-09-11, and the reason is worth keeping.
 *
 * It never reached most callers. A discovery record only refreshes on a new
 * settlement, so on 2026-09-03 just 7 of 67 indexed rows advertised Polygon at
 * all — the question "did anyone pay on it" was being asked of a catalogue that
 * had never offered it to ninety percent of its readers. No Polygon settlement
 * was ever observed, though that is weaker than it sounds: two public Polygon
 * RPCs failed when the check was finally run, so the absence is inferred from
 * our own records rather than confirmed on that chain.
 *
 * What decided it was the cost of keeping it. Quoting two networks in one
 * `accepts[]` gives a payer a choice it may not want: a buyer that binds one
 * route to one network has to resolve the ambiguity or skip the resource, and
 * at least one routing client reported skipping ours for exactly that. Paying
 * that price for a network with no observed demand is the wrong trade.
 *
 * Emptying this array removes Polygon from everywhere at once — the challenge,
 * the resource server registration, and the index-health network check — which
 * is why the list exists rather than the ids being written out per call site.
 */
export const EXTRA_NETWORKS: Network[] = [];

/** Every network a payer may settle on, primary first. */
export const ALL_NETWORKS: Network[] = [NETWORK, ...EXTRA_NETWORKS];

/** USDC on Base mainnet — the asset x402 "exact" settles in by default. */
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// ── Solana payments (Phase 2 — additive, gated, Base-safe by construction) ───
// Accepting USDC on Solana is additive. The *structural* safety is in
// x402-server.ts `facilitatorSupportsSolana()`: the route advertises the Solana
// accepts entry ONLY when the live, initialized facilitator supported-map
// confirms (exact, SOLANA_NETWORK). If it isn't confirmed (wrong string, CDP
// doesn't support it, flag off), the entry is simply omitted — so Base's 402 is
// byte-for-byte unchanged and cannot throw. This flag just lets us kill it
// instantly via env without a deploy.
/** Canonical CAIP-2 for Solana mainnet. NOT "solana:mainnet" — that string is not
 *  what CDP's /supported returns; advertising it threw "Facilitator does not
 *  support exact on solana:mainnet" and, via the single shared accepts[] loop,
 *  took Base down with it. Verified vs @x402/svm SOLANA_MAINNET_CAIP2 + CDP docs. */
export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
/** Solana devnet CAIP-2 — the test rail (@x402/svm SOLANA_DEVNET_CAIP2). */
export const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
/** The Solana network we advertise. Env override only to switch to devnet for a
 *  test deploy; defaults to the canonical mainnet CAIP-2. */
export const SOLANA_NETWORK: Network = (process.env.SOLANA_X402_NETWORK?.trim() || SOLANA_MAINNET) as Network;
/** USDC on Solana (SPL mint). */
export const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// ── Tempo (groundwork — NOT yet a live payment network) ──────────────────────
// Tempo is Stripe+Paradigm's EVM payments L1 (chain 4217, live 2026-03-18). It's
// a real x402 venue — aisa.one does ~$2,084/mo entirely on Tempo — so accepting
// USDC there would tap a market we're absent from. Two deliberate blockers before
// it can be flipped on:
//   1. Settlement: our CDP facilitator settles Base + Solana, NOT Tempo — Tempo's
//      x402 runs on Stripe's Machine Payments Protocol facilitator. We'd wait for
//      CDP to add eip155:4217, or register Stripe's facilitator/scheme ourselves.
//   2. EVM ambiguity: Tempo and Base are both eip155, so advertising both in one
//      accepts[] hands an EVM payer a choice to resolve — the exact reason
//      EXTRA_NETWORKS is empty. Enabling Tempo means handling that, not appending.
// These constants live here so enabling is a config change, not a code hunt. The
// plan + decision is in TEMPO.md. Nothing here is wired into the live accepts[].
export const TEMPO_NETWORK: Network = "eip155:4217";
export const TEMPO_CHAIN_ID = 4217;
export const TEMPO_RPC_URL = process.env.TEMPO_RPC_URL?.trim() || "https://rpc.tempo.xyz";
/** USDC on Tempo. */
export const TEMPO_USDC = "0x20c000000000000000000000b9537d11c60e8b50";

/** Where Solana USDC lands — a base58 Solana address, NEVER the EVM payTo. */
export function getSolanaPayTo(): string {
  return process.env.SOLANA_PAY_TO?.trim() || "";
}
/** Want to accept Solana. Still env-gated AND defaults OFF — but the real
 *  Base-safety is the facilitator supported-map guard, so even a stray
 *  ENABLE_SOLANA_PAYMENTS can no longer 503 Base: the entry is only advertised
 *  when the live facilitator confirms it. */
export function isSolanaPaymentsEnabled(): boolean {
  return process.env.ENABLE_SOLANA_PAYMENTS === "true" && !!getSolanaPayTo();
}

export const BASESCAN_TX = (hash: string) => `https://basescan.org/tx/${hash}`;
export const BASESCAN_ADDR = (addr: string) => `https://basescan.org/address/${addr}`;

/** Coinbase Builder Code checker — paste a settlement tx hash to verify attribution. */
export const BUILDER_CODE_CHECKER = "https://buildercode-checker.vercel.app/";

/** Builder Code pattern enforced by ERC-8021 / the x402 extension. */
export const BUILDER_CODE_PATTERN = /^[a-z0-9_]{1,32}$/;

/**
 * This project's Base Builder Code (from dashboard.base.org → Settings → Builder
 * Codes). Public by design — it is written into settlement calldata on-chain.
 * Used as the default for both the app code (`a`) and client code (`s`);
 * override via env to reuse this project under a different code.
 *
 * IMPORTANT: Builder Codes are issued PER VERIFIED DOMAIN. This is the code for
 * 402.com.tr (the production domain). bc_0438m5ng belongs to the old
 * 402-eight.vercel.app domain — using it while serving from 402.com.tr credits
 * the volume to the wrong domain entry on the Base dashboard.
 */
const DEFAULT_BUILDER_CODE = "bc_pa0gqlv1";

export interface AppConfig {
  /** App builder code (`a`) — declared by the seller on every paid route. */
  appBuilderCode: string;
  /** Client builder code (`s`) — attached by the buyer to every payment. */
  clientBuilderCode: string;
  /** Address that receives the USDC payments (the seller's wallet). */
  payTo: string;
  /** Buyer signer key used by the server buyer to pay. Server-only secret. */
  buyerPrivateKey: string | undefined;
  /** CDP API credentials for the Base mainnet facilitator. */
  cdpApiKeyId: string | undefined;
  cdpApiKeySecret: string | undefined;
  /** Optional RPC override for reading settlement calldata. */
  rpcUrl: string | undefined;
  /** Master switch for the server buyer (`/api/buy`). Off → view-only showcase. */
  enableBuyer: boolean;
  /** Optional shared secret required to call `/api/buy` when set. */
  buyAccessToken: string | undefined;
  /** Owner-only secret to view the private revenue dashboard (/stats). */
  statsToken: string | undefined;
  /**
   * Shared secret for trusted FIRST-PARTY services (e.g. Warden / warden402.xyz)
   * to call paid endpoints WITHOUT settling x402 — so our own products don't bill
   * themselves. Sent as the `X-Warden-Internal` header. Unset → no bypass (safe default).
   */
  internalSecret: string | undefined;
  /** Owner's own source hashes (your devices) so /stats can exclude them from "external visitors". */
  ownerSources: string[];
  /**
   * Wallets we control, lowercased. Their payments are real settlements on chain
   * and indistinguishable from a customer's there, so /stats counts them
   * separately rather than as demand — a test call that reads back as revenue is
   * how a quiet week gets mistaken for a good one.
   */
  ownWallets: string[];
}

export function getConfig(): AppConfig {
  const production = process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production";
  const buyerFlag = process.env.ENABLE_BUYER?.trim().toLowerCase();

  return {
    appBuilderCode: process.env.APP_BUILDER_CODE?.trim() || DEFAULT_BUILDER_CODE,
    clientBuilderCode: process.env.CLIENT_BUILDER_CODE?.trim() || DEFAULT_BUILDER_CODE,
    payTo: process.env.PAY_TO_ADDRESS?.trim() || "",
    buyerPrivateKey: process.env.BUYER_PRIVATE_KEY?.trim() || undefined,
    cdpApiKeyId: process.env.CDP_API_KEY_ID?.trim() || undefined,
    cdpApiKeySecret: process.env.CDP_API_KEY_SECRET?.trim() || undefined,
    rpcUrl: process.env.BASE_RPC_URL?.trim() || undefined,
    enableBuyer: production ? buyerFlag === "true" : buyerFlag !== "false",
    buyAccessToken: process.env.BUY_ACCESS_TOKEN?.trim() || undefined,
    statsToken: process.env.STATS_TOKEN?.trim() || undefined,
    internalSecret: process.env.WARDEN_INTERNAL_SECRET?.trim() || undefined,
    ownerSources: (process.env.OWNER_SOURCES || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    // payTo is always ours; the rest come from OWN_WALLETS and OWN_WALLETS_EXTRA
    // (comma-separated). A sensitive Vercel var cannot be read back to append to
    // it, so new wallets go into the second one instead of retyping the first.
    ownWallets: [
      ...(process.env.OWN_WALLETS || "").split(","),
      ...(process.env.OWN_WALLETS_EXTRA || "").split(","),
      process.env.PAY_TO_ADDRESS || "",
      OKX_SELLER_WALLET,
    ]
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^0x[0-9a-f]{40}$/.test(s)),
  };
}

/**
 * Public Base App id for the `base:app_id` verification meta tag.
 *
 * Safe to expose (it's a public meta tag). Falls back to the project's app id so
 * the tag always renders even when NEXT_PUBLIC_BASE_APP_ID isn't set on the host.
 * Override via env to reuse this project for a different Base app.
 */
const DEFAULT_BASE_APP_ID = "6a3a16d373eebca465279cc8";

export function getBaseAppId(): string | undefined {
  return process.env.NEXT_PUBLIC_BASE_APP_ID?.trim() || DEFAULT_BASE_APP_ID;
}

/** Canonical public site origin (no trailing slash). Override via NEXT_PUBLIC_SITE_URL. */
export function getSiteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://402.com.tr").replace(/\/$/, "");
}

/** True when the server is fully wired to settle real payments on mainnet. */
export function sellerReady(c: AppConfig): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!c.payTo) missing.push("PAY_TO_ADDRESS");
  if (!c.cdpApiKeyId) missing.push("CDP_API_KEY_ID");
  if (!c.cdpApiKeySecret) missing.push("CDP_API_KEY_SECRET");
  return { ok: missing.length === 0, missing };
}

/** True when the server buyer can actually pay. */
export function buyerReady(c: AppConfig): { ok: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!c.buyerPrivateKey) missing.push("BUYER_PRIVATE_KEY");
  return { ok: missing.length === 0, missing };
}
