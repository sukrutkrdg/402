/**
 * The board for Coinbase's tokenized equities on Base.
 *
 * One claim, made checkable: on a B20 Asset token `multiplier()` is not applied
 * to `balanceOf()`, so the number a wallet shows is not the number of shares
 * owned. That was measured, not inferred — token
 * 0xb2000000000000000000000971c4062c121ca876 had its multiplier moved 1.0 → 2.0
 * at block 50819308, and a holder's balanceOf read 100000000 at block 50819307
 * and 100000000 at block 50819309. The page cites the block so a reader can
 * check it rather than believe it.
 *
 * Free on purpose. A proof behind a paywall persuades nobody; the paid surface
 * is the per-wallet answer.
 */

import Link from "next/link";
import { ChartNoAxesColumnIncreasing, FileCheck2, ShieldCheck } from "lucide-react";
import { readStockBoard } from "@/lib/tokenized-stocks";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/stocks",
  title: "Tokenized Stocks on Base — x402 Bazaar",
  description:
    "Every one of Coinbase's tokenized equities on Base: live multiplier, supply and issuance status, and why balanceOf is not the share count.",
});

// The facts move on the order of weeks; a multiplier change is caught by a cron,
// not by whoever loads this page.
export const revalidate = 60;

function Cell({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <td className={className}>{children}</td>;
}

export default async function StocksPage() {
  const board = await readStockBoard();
  const issued = board.rows.filter((r) => r.issued === true);
  const pending = board.rows.filter((r) => r.issued === false);

  return (
    <div className="flex flex-col">
      <PageHero
        icon={ChartNoAxesColumnIncreasing}
        eyebrow="Tokenized equities on Base"
        title="Your wallet is showing you the wrong number of shares"
        description={
          <>
            Coinbase&apos;s tokenized stocks are <strong>B20 Asset</strong> tokens, and corporate actions — a split,
            a reverse split, a dividend adjustment — are settled by moving the token&apos;s <code className="codechip">multiplier</code>.
            The catch: <strong>B20 does not apply that multiplier to <code className="codechip">balanceOf</code></strong>.
            Your entitlement changes; the number every wallet, explorer and portfolio app displays does not.
          </>
        }
      />

      <section className="page-panel flex flex-col gap-2">
        <div className="page-section-title"><FileCheck2 size={17} aria-hidden="true" /> Measured on the real thing — the first corporate action, 14 Sep 2026</div>
        <p className="page-small page-muted">
          <strong className="text-[color:var(--text)]">GOOGLc</strong>&apos;s multiplier moved{" "}
          <strong className="text-[color:var(--text)]">1.0 → 1.000377118676784179</strong> in block{" "}
          <strong className="text-[color:var(--text)]">51310619</strong>. Read either side of it, Uniswap V4&apos;s
          PoolManager — the largest holder — returns <code className="codechip">balanceOf</code> ={" "}
          <strong className="text-[color:var(--text)]">49170507575</strong> at block 51310618 and{" "}
          <strong className="text-[color:var(--text)]">49170507575</strong> at block 51310620.{" "}
          <code className="codechip">totalSupply</code> is unchanged at <strong className="text-[color:var(--text)]">625695500195</strong> too,
          so nothing was minted.
        </p>
        <p className="page-small page-muted">
          That position is entitled to about <strong className="text-[color:var(--text)]">0.185</strong> more
          shares than it was the block before, and every contract, wallet and indexer reading{" "}
          <code className="codechip">balanceOf</code> still shows the old number. This is the event
          the page was built for, and it has now happened once — which is the whole argument for
          reading the entitlement rather than the balance.
        </p>
        <Link className="page-link w-fit text-xs font-semibold" href="/stocks/first-corporate-action">
          The full record, with the commands to verify it yourself
        </Link>
      </section>

      <section className="page-section flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="page-section-title">All {board.count} on chain — {board.issuedCount} issued</h2>
          <span className="page-small page-muted">
            live from Base · {new Date(board.asOf).toISOString().slice(0, 16).replace("T", " ")} UTC
            {board.degraded ? " · some reads unavailable, shown as —" : ""}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="page-table">
            <thead>
              <tr>
                <th>Symbol</th><th>Company</th><th className="text-right">Supply (shares)</th><th className="text-right">Multiplier</th><th>Transfers</th>
              </tr>
            </thead>
            <tbody>
              {issued.map((r) => (
                <tr key={r.token}>
                  <Cell className="font-mono font-semibold">{r.sym}</Cell>
                  <Cell className="page-muted">{r.name}</Cell>
                  <Cell className="text-right font-mono">{r.supplyShares === null ? "—" : r.supplyShares.toLocaleString("en-US")}</Cell>
                  <Cell className="text-right font-mono">
                    {r.multiplierRatio === null ? "—" : r.multiplierRatio === 1 ? <span className="page-muted">1.0</span> : <span className="font-semibold text-[color:var(--warning)]">{r.multiplierRatio}×</span>}
                  </Cell>
                  <Cell>
                    {r.transferPaused === null ? <span className="page-muted">—</span> : r.transferPaused ? <span className="text-[color:var(--danger)]">paused</span> : <span className="text-[color:var(--success)]">live</span>}
                  </Cell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {pending.length > 0 && (
          <div className="page-panel flex flex-col gap-1">
            <div className="text-sm font-semibold">Deployed, not yet issued — {pending.map((r) => r.sym).join(", ")}</div>
            <p className="page-small page-muted">
              All {board.count} contracts were created within five minutes of each other on 2026-07-26;
              supply arrives in batches. These have a live contract and zero supply, so they are the next
              launches — visible here because this reads the chain rather than waiting for an announcement.
            </p>
          </div>
        )}

        <p className="page-small page-muted">{board.finding}</p>

        {board.rows.some((r) => r.scheduled.status === "scheduled") ? (
          <div className="page-panel flex flex-col gap-1">
            <div className="page-section-title"><FileCheck2 size={16} aria-hidden="true" /> Scheduled corporate action — read before it lands</div>
            <p className="page-small page-muted">{board.scheduledActions}</p>
          </div>
        ) : (
          <p className="page-small page-muted">{board.scheduledActions}</p>
        )}
      </section>

      <section className="page-panel flex flex-col gap-3">
        <h2 className="page-section-title"><ShieldCheck size={17} aria-hidden="true" /> How we know which tokens these are</h2>
        <p className="page-small page-muted">
          Not from a list. A token qualifies by who administers its <code className="codechip">TRANSFER_SENDER_POLICY</code> on chain — the policy operator
          behind Coinbase&apos;s confirmed issuances. A lookalike can copy the ticker, the company name and even a{" "}
          <code className="codechip">0xb200…</code> vanity address; it cannot borrow the policy administrator. That is why the six equities issued on 2026-09-03 were already
          covered the day they went live, and why a fourteenth needs no code change from us.
        </p>
        <p className="page-small page-muted">
          The same read reports holder-eligibility gating and gated mint as the <strong className="text-[color:var(--text)]">regulated shape they are</strong>, not as red flags — a
          risk model that scores a compliant issuer as dangerous is worse than none.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-3">
        <h2 className="page-section-title">Who is allowed to hold these today</h2>
        <p className="page-small page-muted">{board.transferPolicy}</p>
        <p className="page-small page-muted">
          Read from the B20 policy registry at <code className="codechip">0x8453…0002</code>:{" "}
          <code className="codechip">policyId(TRANSFER_SENDER_POLICY)</code> on the token, then{" "}
          <code className="codechip">isAuthorized(policyId, address)</code> on the registry. The
          address we test with is a canary chosen for having no relationship to any of this — never
          KYC&apos;d, never a holder. Deliberately not one of our own wallets: a canary that could be
          individually allow-listed cannot detect a general tightening.
        </p>
        <p className="page-small page-muted">
          What this does <strong className="text-[color:var(--text)]">not</strong> mean: that these tokens are
          unrestricted, or that they will stay this way. Eligibility is enforced where the shares are
          issued and redeemed, which is Coinbase&apos;s own app — not at transfer. And a live policy
          id is something an administrator can change at any block, with nothing about the token
          address, its ABI or its multiplier changing to announce it. We re-read all {board.count} every day and say so the moment an answer moves.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-2">
        <h2 className="page-section-title">What this page is not</h2>
        <p className="page-small page-muted">
          It is every tokenized equity <strong className="text-[color:var(--text)]">Coinbase</strong> has
          issued on Base, and it is complete: of the many 8-decimal B20 tokens on Base, only these {board.count} are administered by Coinbase&apos;s tokenized-stock operator — the rest are
          test tokens and other issuers&apos; assets. It is <strong className="text-[color:var(--text)]">not</strong> every tokenized stock on
          Base. Other issuers are here too, and they are built differently: Bitwise&apos;s <code className="codechip">Mag7X</code> and xStocks&apos;{" "}
          <code className="codechip">AAPLx</code> are plain ERC-20 with 18 decimals and no <code className="codechip">multiplier()</code>.
        </p>
        <p className="page-small page-muted">
          That difference is why they are absent rather than pending. Both claims this page rests on
          are B20 claims: membership is decided by the transfer-policy administrator, which a plain
          ERC-20 does not have — we would be back to a hardcoded list, the thing the section above
          says we do not keep. And the balance gap does not exist for them at all: with no
          multiplier, <code className="codechip">balanceOf</code> really is the share count. Listing
          them here would mean asserting two things about them that are not true.
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><FileCheck2 size={17} aria-hidden="true" /> For agents</h2>
        <p className="page-small page-muted max-w-3xl">
          This board is free. The per-wallet answer is a paid call — it returns both numbers for
          every holding, so an agent can see the gap rather than inherit it:
        </p>
        <pre className="page-code">{`curl "https://402.com.tr/api/x402/stock-position?wallet=0x…"
# 402 → pay $0.03 USDC over x402 → 200

{
  "held": 10,
  "positions": [
    { "symbol": "NVDAc",
      "rawBalance": "247479847018",   // what balanceOf returns
      "reportedShares": 2474.79847,    // what your wallet shows
      "multiplierRatio": 1,
      "entitledShares": 2474.79847,    // what you actually own
      "adjusted": false }
  ],
  "coverage": { "walletBalance": true, "uniswapV4Lp": false, "aaveCollateral": false }
}`}</pre>
        <p className="page-small page-muted max-w-3xl">
          The <code className="codechip">coverage</code> block is published on every response.
          Wallet-held balances are counted; pool, vault and lending exposure is not, and is declared
          rather than silently returned as zero — an omission that looks like a zero is how a
          position API causes the loss it exists to prevent.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link className="btn btn-primary btn-sm" href="/app?service=stock-position">Try stock-position</Link>
          <Link className="btn btn-secondary btn-sm" href="/agents">All agent endpoints</Link>
          <a className="btn btn-ghost btn-sm" href="/api/stocks">This board as JSON</a>
        </div>
      </section>

      <p className="page-small page-muted">
        Read-only onchain data. No trading, no custody, no advice. Multipliers are re-read daily and
        the figures above are whatever the chain returned on this page load — the first corporate
        action across these {board.count} landed on 14 September 2026, and this page makes no claim
        about any history beyond what it can show you.
      </p>
    </div>
  );
}