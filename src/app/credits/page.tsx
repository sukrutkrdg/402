import { CREDIT_TIERS } from "@/lib/credits";
import { SERVICES } from "@/lib/services";
import { Ticket } from "lucide-react";
import { Providers } from "../app/providers";
import CreditsClient from "./CreditsClient";
import NearCreditsClient from "./NearCreditsClient";
import { nearCreditsOn } from "@/lib/near-funding";
import { ethCreditsOn } from "@/lib/eth-credits";
import { pageMetadata } from "@/lib/page-metadata";
import { PageHero } from "@/components/ui/PageHero";

export const metadata = pageMetadata({
  path: "/credits",
  title: "Prepaid API credits — x402 Bazaar",
  description:
    "Buy a prepaid balance once and your agent calls every API in the catalog with no wallet, no signature per call and no API key. Pay with USDC on Base, a card through Coinbase, or NEAR (USDC, USDT or NEAR via NEAR Intents).",
});

export const dynamic = "force-dynamic";

export default function CreditsPage() {
  const tiers = Object.entries(CREDIT_TIERS).map(([tier, v]) => ({ tier, ...v }));
  const visible = SERVICES.filter((s) => !s.hidden).length;

  return (
    <div className="flex flex-col">
      <PageHero
        icon={Ticket}
        eyebrow="Prepaid credits"
        title="Pay once. Your agent never signs again."
        description={
          <>
            One purchase gives you a credit token. Send it as the <code className="codechip">x-credit-token</code> header and all {visible} services work — no
            wallet, no signature per call, no API key, no subscription. Each call debits its own price from the balance.
          </>
        }
      />

      <Providers>
        <CreditsClient tiers={tiers} />
      </Providers>

      {nearCreditsOn() && <NearCreditsClient tiers={tiers} />}

      <section className="page-panel flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Why buy credit instead of paying per call</h2>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-gray-400">
          <li>
            <strong className="text-gray-200">Your agent needs no wallet.</strong> Paying x402 per call means
            a funded key and a signature every time. A credit token is just a header — safe to hand to an MCP
            client, a CI job, or a teammate.
          </li>
          <li>
            <strong className="text-gray-200">No per-call settlement.</strong> Calls answer immediately
            instead of waiting on a facilitator round trip.
          </li>
          <li>
            <strong className="text-gray-200">Refusals aren&apos;t billed.</strong> If a check can&apos;t be
            answered because an upstream feed is down, the call is refunded automatically.
          </li>
          <li>
            <strong className="text-gray-200">Bigger packs carry a bigger bonus</strong> — $5 +10%, $20 +20%,
            $50 +30%, $100 +40%, $250 +50%. The balance is good for 180 days and re-buying tops up the same way.
          </li>
          <li>
            <strong className="text-gray-200">High-frequency? Your per-call cost drops as you commit.</strong>{" "}
            A $250 loop pack lands a $0.02 check at ~$0.013 — a real volume discount for agents that poll in a
            loop, with no wallet or signature after the first purchase.
          </li>
        </ul>
        <p className="text-sm text-gray-400">
          <strong className="text-gray-200">Running many agents?</strong> Give each one its own child token
          instead of your main one. Children spend from your balance — nothing extra to buy — under a daily cap,
          an optional per-call limit and service allowlist you set. Pausing or deleting one stops it on its
          very next call.{" "}
          <a className="page-link" href="/fleet">
            Manage a fleet
          </a>{" "}
          ·{" "}
          <a className="page-link" href="/partners">
            Wallet &amp; platform partners
          </a>
          .
        </p>
        <p className="text-xs text-gray-500">
          Prefer to script it? The same purchase works headlessly over x402:{" "}
          <code className="text-sky-300">/api/x402/buy-credits?tier=0.25|1|5|20|50|100|250</code>{" "}
          (for a pack above $1 allow it in your client first:{" "}
          <code className="text-sky-300">{`client.setSpendControls({ maxAmountPerPayment: "$5" })`}</code>)
          {ethCreditsOn() && (
            <>
              , from Ethereum mainnet with a single USDC transfer at{" "}
              <a className="page-link" href="/credits/ethereum">
                /credits/ethereum
              </a>{" "}
              (<code className="text-sky-300">POST /api/credits/ethereum</code>)
            </>
          )}
          {nearCreditsOn() && (
            <>
              , or from NEAR with <code className="text-sky-300">POST /api/credits/near/quote</code> (see{" "}
              <a className="page-link" href="/agents">
                For agents
              </a>
              )
            </>
          )}
          .
        </p>
      </section>
    </div>
  );
}
