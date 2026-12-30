/**
 * Accept a payment whose EVM addresses differ from ours only in letter case.
 *
 * An x402 v2 client sends back the payment option it chose, and @x402/core
 * compares that copy with ours as plain text. EVM addresses have two common
 * spellings (all lower case, and EIP-55 mixed case) for the same account. We
 * publish `payTo` in lower case; vAPI's browser client rewrites it with viem's
 * `getAddress`, so every payment made there failed with "No matching payment
 * requirements" before settlement (seen 2026-12-30).
 *
 * The library's strict comparison still decides. We only replace `payTo` and
 * `asset` in the client's copy with our own spelling when they are the same
 * address, then ask it again: amount, network, scheme and timeout must still
 * match exactly. The signature covers the authorization, not this copy.
 *
 * Solana is left alone: base58 is case sensitive, so other case = other account.
 */
import type { x402ResourceServer } from "@x402/core/server";

const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;

const sameEvmAddress = (a: unknown, b: unknown): boolean =>
  typeof a === "string" &&
  typeof b === "string" &&
  EVM_ADDRESS.test(a) &&
  EVM_ADDRESS.test(b) &&
  a.toLowerCase() === b.toLowerCase();

export function acceptAnyAddressCase(server: x402ResourceServer): x402ResourceServer {
  const strict = server.findMatchingRequirements.bind(server);
  server.findMatchingRequirements = (available, payload) => {
    const exact = strict(available, payload);
    const accepted = payload.accepted;
    if (exact || !accepted || !String(accepted.network).startsWith("eip155:")) return exact;

    for (const ours of available) {
      if (ours.network !== accepted.network) continue;
      if (!sameEvmAddress(ours.payTo, accepted.payTo) || !sameEvmAddress(ours.asset, accepted.asset)) continue;
      const respelled = { ...accepted, payTo: ours.payTo, asset: ours.asset };
      const match = strict([ours], { ...payload, accepted: respelled });
      if (match) {
        // The facilitator is sent this payload next, so it must agree with `match`.
        payload.accepted = respelled;
        return match;
      }
    }
    return undefined;
  };
  return server;
}
