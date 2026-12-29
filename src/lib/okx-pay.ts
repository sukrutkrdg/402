/**
 * Payments on X Layer for the OKX.AI marketplace.
 *
 * OKX.AI lists a paid HTTP service only when its 402 asks for payment on X Layer
 * (eip155:196); our normal routes charge on Base and were refused for it on
 * 2026-12-29. Coinbase's facilitator does not settle X Layer, OKX's does.
 *
 * Everything here serves /api/okx/* only. The resource server is a separate
 * instance, so nothing on this rail can touch the Base or Solana challenge.
 */

import "server-only";
import { createHmac } from "node:crypto";
import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server";
import type {
  Network,
  PaymentPayload,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse,
} from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { priceMills } from "./price";

export const XLAYER: Network = "eip155:196";

/** USD₮0 on X Layer. Name and version are its EIP-712 domain, checked against
 *  DOMAIN_SEPARATOR() on chain: a wrong one makes every signature invalid. */
export const XLAYER_USDT0 = {
  address: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
  name: "USD₮0",
  version: "1",
} as const;

/** The services listed on OKX.AI. Anything else is a 404 on this rail. */
export const OKX_SERVICES: ReadonlySet<string> = new Set([
  "token-verdict",
  "sol-token-verdict",
  "token-risk",
  "token-approvals",
  "holiday-calendar",
]);

interface OkxKeys {
  apiKey: string;
  secretKey: string;
  passphrase: string;
}

/** The three keys, or null while any is missing (the route then answers 503). */
export function okxKeys(env: Record<string, string | undefined> = process.env): OkxKeys | null {
  const apiKey = env.OKX_API_KEY?.trim();
  const secretKey = env.OKX_SECRET_KEY?.trim();
  const passphrase = env.OKX_PASSPHRASE?.trim();
  return apiKey && secretKey && passphrase ? { apiKey, secretKey, passphrase } : null;
}

/** A service price ("$0.03") as an exact amount of USD₮0 (6 decimals). */
export function xlayerPrice(price: string) {
  const mills = priceMills(price);
  if (!Number.isInteger(mills) || mills <= 0) throw new Error(`Cannot price "${price}" on X Layer`);
  return {
    asset: XLAYER_USDT0.address,
    amount: String(mills * 1000),
    extra: { name: XLAYER_USDT0.name, version: XLAYER_USDT0.version },
  };
}

type OkxSettle = SettleResponse & { status?: "pending" | "success" | "timeout" };
type OkxSettleStatus = { success?: boolean; status?: "pending" | "success" | "failed"; errorReason?: string };

const BASE_URL = "https://web3.okx.com";
const PREFIX = "/api/v6/pay/x402";

/** OKX's facilitator: the x402 verify/settle calls, signed the OKX REST way. */
export class OkxFacilitator implements FacilitatorClient {
  constructor(
    private readonly keys: OkxKeys,
    private readonly pollMs = 1_500,
  ) {}

  private async call<T>(method: "GET" | "POST", path: string, timeoutMs: number, payload?: unknown): Promise<T> {
    const full = PREFIX + path;
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = new Date().toISOString();
    const sign = createHmac("sha256", this.keys.secretKey).update(timestamp + method + full + body).digest("base64");
    const res = await fetch(BASE_URL + full, {
      method,
      headers: {
        "OK-ACCESS-KEY": this.keys.apiKey,
        "OK-ACCESS-SIGN": sign,
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": this.keys.passphrase,
        "content-type": "application/json",
      },
      ...(body ? { body } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as { code?: string | number; msg?: string; data?: unknown } | null;
    // OKX also reports errors inside an HTTP 200, as a non-zero code.
    const failed = json?.code !== undefined && String(json.code) !== "0";
    if (!res.ok || !json || failed) {
      throw new Error(`OKX ${path.split("?")[0]} failed: HTTP ${res.status}${json?.code !== undefined ? `, code ${json.code}` : ""}`);
    }
    return (json.data ?? json) as T;
  }

  getSupported(): Promise<SupportedResponse> {
    return this.call("GET", "/supported", 8_000);
  }

  verify(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<VerifyResponse> {
    return this.call("POST", "/verify", 10_000, { x402Version: 2, paymentPayload, paymentRequirements });
  }

  /**
   * Settle and wait for the chain. OKX otherwise answers `success: true` with
   * status "pending" before the transfer is mined, and we would hand over the
   * result for a payment that can still fail.
   */
  async settle(paymentPayload: PaymentPayload, paymentRequirements: PaymentRequirements): Promise<SettleResponse> {
    const r = await this.call<OkxSettle>("POST", "/settle", 20_000, {
      x402Version: 2,
      paymentPayload,
      paymentRequirements,
      syncSettle: true,
    });
    if (r.status !== "pending" && r.status !== "timeout") return r;
    const unconfirmed = { ...r, success: false, errorReason: "settlement_unconfirmed" };
    if (!r.transaction) return unconfirmed;
    for (let i = 0; i < 5; i++) {
      await new Promise((done) => setTimeout(done, this.pollMs));
      const s = await this.call<OkxSettleStatus>(
        "GET",
        `/settle/status?txHash=${encodeURIComponent(r.transaction)}`,
        4_000,
      ).catch(() => null);
      // The receipt goes to the buyer: it must not still say "timeout" for a payment that went through.
      if (s?.status === "success") return { ...r, success: true, status: "success" } as SettleResponse;
      if (s?.status === "failed") return { ...r, success: false, errorReason: s.errorReason || "settlement_failed" };
    }
    return unconfirmed;
  }
}

let cached: x402ResourceServer | undefined;
let init: Promise<void> | undefined;

/** The X Layer resource server, initialised once per instance; a failed handshake is retried by the next request. */
export async function getOkxServer(keys: OkxKeys): Promise<x402ResourceServer> {
  const server = (cached ??= new x402ResourceServer(new OkxFacilitator(keys)).register(XLAYER, new ExactEvmScheme()));
  init ??= server.initialize().catch((err: unknown) => {
    init = undefined;
    throw err;
  });
  await init;
  return server;
}
