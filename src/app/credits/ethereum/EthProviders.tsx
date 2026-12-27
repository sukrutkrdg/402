"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createConfig, http, WagmiProvider } from "wagmi";
import { mainnet } from "wagmi/chains";
import { coinbaseWallet, injected } from "wagmi/connectors";
import { farcasterMiniApp } from "@farcaster/miniapp-wagmi-connector";

/**
 * Ethereum-only wagmi config for /credits/ethereum.
 *
 * The global wagmiConfig puts Base (8453) first for x402 payments, which makes
 * multi-chain extensions like OKX Wallet bind 402.com.tr to Base and warn
 * "dApp and wallet are connected to different networks" when the user is on
 * Ethereum Mainnet. Keeping chains: [mainnet] here binds this page strictly to
 * Ethereum Mainnet (0x1) without touching the Base-first pages.
 */
const ethWagmiConfig = createConfig({
  chains: [mainnet],
  transports: { [mainnet.id]: http() },
  connectors: [
    farcasterMiniApp(),
    coinbaseWallet({ appName: "x402 Bazaar", preference: { options: "all" } }),
    injected({ shimDisconnect: true }),
  ],
});

const queryClient = new QueryClient();

export function EthProviders({ children }: { children: React.ReactNode }) {
  return (
    <WagmiProvider config={ethWagmiConfig}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
