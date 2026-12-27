/**
 * Shared on-chain settlement guards across Base (/api/onchain/[service]) and
 * Ethereum (/api/credits/ethereum).
 *
 * Prevents an x402 EIP-3009 settlement (AuthorizationUsed) or an x402 Permit2
 * proxy settlement from being replayed a second time as a plain wallet transfer.
 */

/** keccak256("AuthorizationUsed(address,bytes32)") emitted by FiatTokenV2 (USDC / EURC). */
export const AUTHORIZATION_USED_TOPIC = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";

/** Canonical Permit2 + x402 Permit2 settlement proxies (exact, upto). */
export const PERMIT2_SETTLEMENT_CONTRACTS: ReadonlySet<string> = new Set([
  "0x000000000022d473030f116ddee9f6b43ac78ba3",
  "0x402085c248eea27d92e8b30b2c58ed07f9e20001",
  "0x4020a4f3b7b90cca423b9fabcc0ce57c6c240002",
]);

export function hasAuthorizationUsed(
  logs: readonly { address: string; topics: readonly string[] }[],
  tokenAddresses: ReadonlySet<string>,
): boolean {
  return logs.some(
    (l) =>
      tokenAddresses.has(l.address.toLowerCase()) &&
      l.topics[0]?.toLowerCase() === AUTHORIZATION_USED_TOPIC,
  );
}

export function touchesPermit2Settlement(receipt: {
  to?: string | null;
  logs: readonly { address: string }[];
}): boolean {
  const touched = [receipt.to, ...receipt.logs.map((l) => l.address)].map((x) => (x ?? "").toLowerCase());
  return touched.some((x) => PERMIT2_SETTLEMENT_CONTRACTS.has(x));
}
