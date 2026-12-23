import { http, createConfig } from "wagmi";
import { arbitrum, avalanche, base, berachain, bsc, linea, mainnet, optimism, polygon, scroll, sonic, unichain, worldchain } from "wagmi/chains";
import { coinbaseWallet, injected } from "wagmi/connectors";
import { farcasterMiniApp } from "@farcaster/miniapp-wagmi-connector";

/**
 * Multi-wallet config so the mini-app works in every context:
 *  - farcasterMiniApp  → inside the Base App / Farcaster host wallet.
 *  - coinbaseWallet     → normal web browser (Coinbase Wallet / Smart Wallet).
 *  - injected           → normal web browser (MetaMask, Rabby, …).
 *
 * The page picks the right connector at connect time (mini-app host vs. plain
 * web), so 402.com.tr/app is payable BOTH from the Base App and from any desktop
 * browser with a wallet — no Base App dependency for humans to pay.
 */
/**
 * Base first (the default and the payment chain); the rest are the chains the
 * /swap page can trade on, so the wallet can be switched to them.
 */
export const SWAP_CHAINS = [base, arbitrum, mainnet, optimism, bsc, polygon, avalanche, linea, unichain, sonic, scroll, berachain, worldchain] as const;

export const wagmiConfig = createConfig({
  chains: SWAP_CHAINS,
  transports: Object.fromEntries(SWAP_CHAINS.map((c) => [c.id, http()])) as Record<(typeof SWAP_CHAINS)[number]["id"], ReturnType<typeof http>>,
  connectors: [
    farcasterMiniApp(),
    coinbaseWallet({ appName: "x402 Bazaar", preference: { options: "all" } }),
    injected({ shimDisconnect: true }),
  ],
});
