import { Wallet } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";
import WalletCheckClient from "./WalletCheckClient";

export const metadata = pageMetadata({
  path: "/wallet-check",
  title: "Is your agent's wallet safe? — x402 Bazaar",
  description:
    "Free check for Base and Solana wallets: see which contracts, apps and agents can move your funds without a new signature, and how to revoke them. No wallet connection, no signature.",
});

export default function WalletCheckPage() {
  return (
    <div className="flex flex-col">
      <PageHero
        icon={Wallet}
        eyebrow="Free wallet check"
        title="Is your agent's wallet safe?"
        description="Paste a Base or Solana address to see who can move its funds without a new signature, and how to stop them."
      >
        <p className="page-small page-muted">
          Read-only: we never ask for a private key, a seed phrase or a signature. We do not store the address; it is
          sent only to the data providers that answer the check.
        </p>
      </PageHero>
      <WalletCheckClient />
    </div>
  );
}
