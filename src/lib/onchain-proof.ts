/**
 * Proof that the wallet redeeming an on-chain payment is the wallet that paid.
 *
 * The on-chain rail authorises a report by a USDC transfer's txHash. A hash is
 * public the moment it is broadcast and payTo is published, so anyone watching
 * the seller wallet could redeem a stranger's fresh payment first: they get the
 * report, the payer gets "already redeemed". The payer now signs this message
 * with the paying wallet, and the server checks it against the Transfer's
 * `from` (EOA or smart wallet: ERC-1271 / ERC-6492, via viem verifyMessage).
 *
 * Shared by the mini app (signs) and the route (verifies) so the text cannot drift.
 */
export function onchainRedeemMessage(txHash: string): string {
  return `x402 Bazaar: redeem on-chain payment ${txHash.toLowerCase()}`;
}
