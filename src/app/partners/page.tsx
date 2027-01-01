import Link from "next/link";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { getSiteUrl } from "@/lib/config";
import { EVM_CHAINS } from "@/lib/evm-chains";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/partners",
  title: "Wallet & Agent Platform Partners — x402 Bazaar",
  description:
    "Embed x402 Bazaar as the default pre-signature token & calldata guard and spend/trade firewall inside AI agent wallets, DEX frontends and bot platforms.",
});

export const dynamic = "force-dynamic";

export default function PartnersPage() {
  const site = getSiteUrl();
  const evmCount = 2 + EVM_CHAINS.filter((c) => c.listed).length; // Base + Arbitrum + listed EVM chains

  return (
    <div className="flex flex-col gap-6">
      <PageHero
        icon={ShieldCheck}
        eyebrow="For Wallets, Exchanges & Agent Platforms"
        title="Default pre-sign guard & spend firewall for AI wallets."
        description={
          <>
            Give every agent wallet a verifiable <code className="codechip">GO / HOLD / STOP</code> gate before it
            signs a trade — across Base, Ethereum, Arbitrum, Optimism, Solana and {evmCount - 4} more EVM chains.
            Non-custodial, Ed25519-signed receipts, zero per-call gas with prepaid fleet tokens.
          </>
        }
      />

      <section aria-labelledby="lcx-heading" className="page-panel flex flex-col gap-6 sm:flex-row sm:items-center sm:gap-8">
        <a
          href="https://dex.lcx.com/business"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="LCX Liberty DEX (opens in a new tab)"
          className="flex h-40 w-full shrink-0 items-center justify-center rounded-2xl border border-base-line bg-white sm:h-44 sm:w-52"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- a small local SVG, nothing to optimize */}
          <img src="/partners/lcx-logo.svg" alt="" width={112} height={112} className="h-28 w-28" />
        </a>
        <div className="flex flex-col items-start gap-3">
          <p className="text-xs font-semibold uppercase tracking-widest text-gray-400">Swap routing partner</p>
          <h2 id="lcx-heading" className="text-2xl font-semibold sm:text-3xl">
            LCX Liberty DEX
          </h2>
          <p className="text-sm text-gray-300">
            Our guarded swaps on Base, Arbitrum, Ethereum and Optimism get a live quote from LCX Liberty DEX and from
            0x, and use whichever gives the better price. x402 Bazaar is listed among the ecosystem partners on the LCX
            Liberty DEX business page.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <a className="btn btn-primary" href="https://dex.lcx.com/business" target="_blank" rel="noopener noreferrer">
              Visit LCX Liberty DEX <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </a>
            <Link className="btn btn-secondary" href="/swap">
              Try a guarded swap
            </Link>
          </div>
        </div>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-lg font-semibold">1 · Pre-Signature Wallet Guard (Honeypot + Calldata + L1 Protections)</h2>
        <p className="text-sm text-gray-300">
          Call <code className="codechip">safe-swap</code> (Base), <code className="codechip">eth-safe-swap</code>{" "}
          (Ethereum), <code className="codechip">arb-safe-swap</code> (Arbitrum) or{" "}
          <code className="codechip">sol-safe-swap</code> (Solana) before prompting the wallet to sign:
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-gray-400">
          <li>
            <strong className="text-gray-200">Honeypot &amp; mutable sell-switch block:</strong> Refuses honeypots and
            tokens whose owner can pause transfers, blacklist buyers, or hike sell taxes after entry — returning{" "}
            <code className="codechip">STOP</code> with nothing to sign.
          </li>
          <li>
            <strong className="text-gray-200">Best-route quote + decoded calldata verification:</strong> Compares{" "}
            <strong className="text-gray-200">0x</strong> and <strong className="text-gray-200">LCX Liberty DEX</strong>{" "}
            side by side (Base, Ethereum, Arbitrum, Optimism) and verifies target contract, exact input amount, minimum
            output floor, independent DexScreener market price, and recipient = the agent&apos;s own wallet.
          </li>
          <li>
            <strong className="text-gray-200">Ethereum L1 protections built in:</strong> Automatic{" "}
            <code className="codechip">approve(spender, 0)</code> reset calldata for non-zero L1 USDT allowances,
            Flashbots / MEV Blocker private-mempool hints, and an optional <code className="codechip">maxGasPct</code>{" "}
            ceiling so L1 gas never exceeds a set share of the trade.
          </li>
        </ul>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-lg font-semibold">2 · Agent Spend &amp; Trade Firewall (Fleet Policy Tokens)</h2>
        <p className="text-sm text-gray-300">
          Platform operators or wallet users fund one treasury balance once — via Base x402, a single{" "}
          <Link className="page-link" href="/credits/ethereum">
            Ethereum mainnet USDC/USDT transfer
          </Link>
          , or NEAR — and issue isolated child <code className="codechip">ck_…</code> tokens per agent via{" "}
          <Link className="page-link" href="/fleet">
            /fleet
          </Link>
          :
        </p>
        <pre className="overflow-x-auto rounded-xl border border-base-line bg-black/60 p-4 text-xs text-sky-200">{`POST ${site}/api/credits/fleet
x-credit-token: ck_PARENT_TREASURY_TOKEN

{
  "label": "lcx-agent-wallet-01",
  "dailyCapUsd": 5,
  "hourlyCapUsd": 1,
  "swapPolicy": {
    "minVerdict": "SAFE",
    "maxTradeUsd": 250,
    "maxSlippageBps": 50,
    "maxGasPct": 10
  }
}`}</pre>
        <p className="text-xs text-gray-400">
          Enforced atomically in Redis Lua on every call: the child agent cannot loosen its owner&apos;s{" "}
          <code className="codechip">swapPolicy</code>, cannot call unguarded swap endpoints, and stops on the very next
          call when paused or revoked (leaving 100% of unspent credit on the parent balance, or refundable back to the
          paying wallet via <code className="codechip">/api/credits/refund</code>).
        </p>
      </section>

      <section className="page-panel flex flex-col gap-3">
        <h2 className="text-lg font-semibold">3 · Commercial &amp; Integration Options</h2>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-gray-400">
          <li>
            <strong className="text-gray-200">Zero-key self-serve today:</strong> Buy a loop pack ($50 +30% → $250 +50%
            bonus, dropping a $0.04 guarded swap to ~$0.027 effective) on{" "}
            <Link className="page-link" href="/credits">
              /credits
            </Link>{" "}
            or{" "}
            <Link className="page-link" href="/credits/ethereum">
              /credits/ethereum
            </Link>
            .
          </li>
          <li>
            <strong className="text-gray-200">Your agents hold money on Tempo:</strong> the same services are sold at{" "}
            <code className="codechip">/api/mpp/&lt;service&gt;</code> for USDC.e over MPP, at the same prices.
          </li>
          <li>
            <strong className="text-gray-200">Embedded wallet &amp; volume partners:</strong> On-chain swap integrator
            fee revenue share (bps settled directly inside the swap transaction) + dedicated SLA/RPC capacity.
          </li>
          <li>
            <strong className="text-gray-200">Machine-readable spec:</strong>{" "}
            <a className="page-link" href="/api/partner-kit">
              GET /api/partner-kit
            </a>{" "}
            ·{" "}
            <a className="page-link" href="/.well-known/x402">
              /.well-known/x402
            </a>{" "}
            ·{" "}
            <a className="page-link" href="/.well-known/agent-registration.json">
              /.well-known/agent-registration.json
            </a>
          </li>
        </ul>
        <p className="text-sm text-gray-300">
          Integrating into an AI wallet or DEX? Reach out at{" "}
          <a className="page-link" href="mailto:contact@402.com.tr">
            contact@402.com.tr
          </a>
          .
        </p>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Swap routing sources</h2>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-gray-400">
          <li>
            <strong className="text-gray-200">Base, Arbitrum, Ethereum and Optimism:</strong> swaps routed through{" "}
            <a className="page-link" href="https://dex.lcx.com/business" target="_blank" rel="noopener noreferrer">
              LCX Liberty DEX
            </a>{" "}
            or{" "}
            <a className="page-link" href="https://0x.org" target="_blank" rel="noopener noreferrer">
              0x
            </a>
            , whichever gives the better price.
          </li>
        </ul>
      </section>
    </div>
  );
}
