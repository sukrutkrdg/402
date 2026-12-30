/**
 * Seller-side x402 wiring.
 *
 * Builds a single `x402ResourceServer` backed by the Coinbase CDP facilitator
 * (required for Base mainnet settlement) and the EVM "exact" scheme. The server
 * is cached across requests so we don't re-handshake the facilitator each call.
 */

import "server-only";
import { x402ResourceServer, HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { builderCodeResourceServerExtension } from "@x402/extensions/builder-code";
import { createFacilitatorConfig } from "@coinbase/x402";
import { acceptAnyAddressCase } from "./payment-address-case";
import { ALL_NETWORKS, getConfig, sellerReady, isSolanaPaymentsEnabled, SOLANA_NETWORK } from "./config";

let cached: x402ResourceServer | undefined;
let initOnce: Promise<void> | undefined;

/**
 * Returns the shared resource server, initialised exactly once per instance.
 *
 * The initialisation is the whole point, and getting it wrong was costing us
 * 503s. `withX402` builds a fresh HTTP wrapper per call and its `isInitialized`
 * flag lives in that wrapper's closure, so with the default
 * `syncFacilitatorOnStart = true` every request re-ran `initialize()`. That does:
 *
 *     this.supportedResponsesMap.clear();          // on the SHARED server
 *     await facilitatorClient.getSupported();      // network call to CDP
 *
 * — it empties the shared map and then goes to the network. Any concurrent
 * request that reached `getSupportedKind()` inside that window found nothing and
 * threw "Facilitator does not support exact on eip155:8453", which surfaced as a
 * 503. It also meant one authenticated CDP round trip per request, on all 141
 * endpoints, including unpaid 402 probes — by far our largest traffic class.
 *
 * So we initialise once here and pass `syncFacilitatorOnStart = false` at the
 * call site. A failed init is not cached: the promise is cleared so the next
 * request retries instead of the instance being permanently poisoned.
 */
export async function getResourceServer(): Promise<x402ResourceServer> {
  const server = buildResourceServer();
  if (!initOnce) {
    initOnce = server.initialize().catch((err: unknown) => {
      initOnce = undefined; // let the next request try again
      throw err;
    });
  }
  await initOnce;
  return server;
}

/** Construct (or reuse) the server itself, without initialising it. */
function buildResourceServer(): x402ResourceServer {
  if (cached) return cached;

  const cfg = getConfig();
  const ready = sellerReady(cfg);
  if (!ready.ok) {
    throw new Error(`Seller not configured. Missing env: ${ready.missing.join(", ")}`);
  }

  const facilitator = new HTTPFacilitatorClient(
    createFacilitatorConfig(cfg.cdpApiKeyId, cfg.cdpApiKeySecret),
  );

  // Register the Bazaar extension so routes that declare a discovery extension
  // get auto-indexed in the x402 Bazaar (CDP's discovery layer) after settlement.
  // One scheme instance per network we advertise. `ExactEvmScheme` is
  // chain-agnostic, so the extra EVM chains cost a registration and nothing
  // else — same code path, same payTo, same settlement shape.
  let server = new x402ResourceServer(facilitator);
  for (const net of ALL_NETWORKS) server = server.register(net, new ExactEvmScheme());
  // Solana (SVM) — additive and gated. Only registers when ENABLE_SOLANA_PAYMENTS
  // is on AND a Solana payTo is set; otherwise the server is identical to Base-only.
  if (isSolanaPaymentsEnabled()) server = server.register(SOLANA_NETWORK, new ExactSvmScheme());
  // Register BOTH server extensions:
  //  - bazaar: auto-indexes routes that declare a discovery extension.
  //  - builder-code: formally declares the server supports ERC-8021 attribution,
  //    so the core recognises and carries the per-route app code (`a`,
  //    declareBuilderCodeExtension in the route) through to a conforming client's
  //    payment payload, which the facilitator then encodes into settlement
  //    calldata. It cannot force a non-conforming client to echo it — that loss
  //    is inherent to x402 — but it makes OUR side of the declaration airtight.
  server = server.registerExtension(bazaarResourceServerExtension);
  // Some clients respell our address (vAPI's does): same account, other letter case.
  cached = acceptAnyAddressCase(server.registerExtension(builderCodeResourceServerExtension));
  return cached;
}

/**
 * The structural Base-safety guard for Solana. Returns true ONLY if the
 * INITIALIZED resource server's facilitator supported-map actually contains
 * (exact, SOLANA_NETWORK) — the same map `buildPaymentRequirements` consults, so
 * it cannot disagree with what the challenge builder will accept.
 *
 * The route advertises the Solana accepts entry only when this is true, so a
 * wrong network string / unsupported facilitator / probe error means the entry
 * is simply omitted and Base's 402 is byte-for-byte unchanged and cannot throw.
 * This is what makes Base un-breakable even if Solana is misconfigured.
 */
export async function facilitatorSupportsSolana(): Promise<boolean> {
  if (!isSolanaPaymentsEnabled()) return false;
  try {
    const server = (await getResourceServer()) as unknown as {
      getSupportedKind?: (x402Version: number, network: string, scheme: string) => unknown;
    };
    if (typeof server.getSupportedKind !== "function") return false;
    return Boolean(server.getSupportedKind(2, SOLANA_NETWORK, "exact"));
  } catch {
    return false; // never let this probe affect the Base path
  }
}
