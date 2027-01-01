import { tempoSnippet } from "@/lib/mpp-info";
import { ERROR_CODES } from "@/lib/error-codes";
import { SERVICES } from "@/lib/services";
import { getSiteUrl } from "@/lib/config";
import { nearCreditsOn } from "@/lib/near-funding";
import { CREDIT_TIERS } from "@/lib/credits";
import { Bot, Blocks, ShieldCheck, Zap } from "lucide-react";
import { PageHero } from "@/components/ui/PageHero";
import { ServiceIcon } from "@/components/ServiceIcon";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata({
  path: "/agents",
  title: "For Agents & Developers — x402 Bazaar",
  description:
    "Connect AI agents to guarded swaps (tokens, tokenized stocks & ETFs, cross-chain) and pay-per-call APIs for token safety, market data and onchain intelligence. No API keys or sign-up: use the free daily tier, a prepaid credit token, or pay USDC over x402. MCP-ready.",
});

const SITE_URL = getSiteUrl();
const TIER_IDS = Object.keys(CREDIT_TIERS);
const BONUS_TEXT = Object.entries(CREDIT_TIERS)
  .map(([id, pack]) => ({ id, bonus: Math.round(pack.credits / pack.usd - 100) }))
  .filter(({ bonus }) => bonus > 0)
  .map(({ id, bonus }) => `$${id} (+${bonus}%)`)
  .join(", ");

function Code({ children }: { children: string }) {
  return <pre className="page-code">{children}</pre>;
}

export default function AgentsPage() {
  const example = SERVICES[0];
  /**
   * The free-tier example has to be a service that actually HAS a free tier.
   *
   * It did not. The quickstart said "every service serves one free call a day"
   * and demonstrated it with `token-risk`, which is one of the 90 services where
   * `freeTier` is false — so the first thing a developer copied returned a 402
   * instead of the promised free result. An outside reader found this on
   * 2026-09-09 by diffing this page against /api/catalog; nothing in our own
   * tests compared the two.
   *
   * Derived rather than hardcoded, and by the same rule /api/catalog publishes
   * (`category !== "AI" && !noFreeTier`), so the two cannot drift apart again.
   */
  const freeExample =
    SERVICES.find((s) => !s.hidden && s.category !== "AI" && !s.noFreeTier && s.params.length > 0) ?? example;
  const freeTierCount = SERVICES.filter((s) => !s.hidden && s.category !== "AI" && !s.noFreeTier).length;
  /** Counted, not typed. A number written into this sentence is the drift we
   *  keep finding on other surfaces, one edit later. */
  const b20Count = SERVICES.filter((s) => !s.hidden && s.category === "B20").length;
  /** Total public services, counted not typed — the one number this page leads with. */
  const serviceCount = SERVICES.filter((s) => !s.hidden).length;
  return (
<div className="flex flex-col">
      <PageHero
        icon={Bot}
        eyebrow="Agents & developers"
        title="Call these APIs from your agent"
        description={
          <>
            <strong>{serviceCount} services</strong>, each a standard HTTP endpoint. No API keys, no sign-up, no subscription —
            and <strong>no wallet needed to start</strong>: <strong>{freeTierCount} of them</strong> serve one free call a
            day if you ask for it with <code className="codechip">?free=1</code>, and a prepaid credit
            token covers the rest with nothing but an HTTP header. AI and metered services are always
            paid — each entry in <a className="page-link" href="/api/catalog">the
            catalogue</a> says which it is under <code className="codechip">freeTier</code>. Pay per
            call in USDC over <strong>x402</strong> only if you want to.
          </>
        }
      />

      <section className="page-panel flex flex-col gap-1">
        <div className="page-section-title"><Blocks size={17} aria-hidden="true" /> Works with Base MCP & the Base agent economy</div>
        <p className="page-small page-muted">
          x402 is a first-class payment rail for Base agents — the same one <strong>Base MCP</strong> uses. Drop the{" "}
          <code className="codechip">x402-bazaar-mcp</code> server into any MCP client (or call the
          HTTP endpoints directly) and your agent gets onchain data + AI reports it can pay for
          per-call, right alongside its Base Account actions. No keys held, gasless for the payer.
        </p>
</section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title"><Zap size={17} aria-hidden="true" /> Quickstart — 30 seconds</h2>
        <p className="text-sm text-gray-400">
          Fastest path: add the MCP server to any MCP client. No key, no wallet, no
          config — it runs on the free tier as-is:
        </p>
        <Code>{`claude mcp add x402-bazaar -- npx -y x402-bazaar-mcp`}</Code>
        <p className="text-sm text-gray-400">
          Nothing to install at all? The same server is hosted at{" "}
          <code className="codechip">https://402.com.tr/mcp</code> (Streamable HTTP, one tool per service) — paste
          that URL into any connector field.
        </p>
        <p className="text-sm text-gray-400">
          When you want more than the daily free call, add either a credit token (no wallet) or a
          wallet key — same command, one extra flag:
        </p>
        <Code>{`claude mcp add x402-bazaar -e X402_CREDIT_TOKEN=ck_… -- npx -y x402-bazaar-mcp
claude mcp add x402-bazaar -e AGENT_PRIVATE_KEY=0x… -- npx -y x402-bazaar-mcp`}</Code>
        <p className="text-sm text-gray-400">
          Or call a free-tier endpoint directly over HTTP — one free call per service per day, no
          wallet. The flag is required: without it you get the 402 challenge, which is deliberate so
          an unpaid probe always sees the price rather than an answer.
        </p>
        <Code>{`curl "${SITE_URL}/api/x402/${freeExample.id}?${freeExample.params.map((p) => `${p.name}=0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed`).join("&")}&free=1"
# or, same thing:  -H "x-402-free: 1"`}</Code>
        <p className="text-sm text-gray-400">
          Paying from code (no MCP)? The whole x402 flow is ~10 lines — the SDK handles the 402,
          signs a USDC payment and retries automatically:
        </p>
        <Code>{`import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY);
const client = new x402Client();
client.register("eip155:8453", new ExactEvmScheme(account));
const payFetch = wrapFetchWithPayment(fetch, client);

const res = await payFetch("${SITE_URL}/api/x402/token-risk?address=0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed");
console.log(await res.json()); // verdict + flags — paid in USDC on Base, automatically`}</Code>
        <p className="text-xs text-gray-500">
          The example above is <code className="codechip">token-risk</code>, which has no free tier —
          it settles a payment on the first call, like every AI and metered service. On a free-tier
          service, once the daily call is used <code className="codechip">?free=1</code> returns a
          teaser preview plus an <code className="codechip">HTTP 402</code>; wire the payment and
          your agent pays a few cents in USDC per call, gasless on Base.
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">1. Discover services (machine-readable)</h2>
        <p className="text-sm text-gray-400">
          Crawl the catalog for every endpoint, price, and input schema:
        </p>
        <Code>{`GET ${SITE_URL}/.well-known/x402
GET ${SITE_URL}/api/catalog`}</Code>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">2. Call an endpoint with x402</h2>
        <p className="text-sm text-gray-400">
          Hit the endpoint, get a <code className="codechip">402</code>, pay, and the SDK retries
          automatically. Example with <code className="codechip">@x402/fetch</code>:
        </p>
        <Code>{`import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY); // holds USDC on Base
const client = new x402Client();
client.register("eip155:8453", new ExactEvmScheme(account));
const fetchWithPay = wrapFetchWithPayment(fetch, client);

// Example: ${example.name} (${example.price})
const res = await fetchWithPay(
  "${SITE_URL}/api/x402/${example.id}?${example.params.map((p) => `${p.name}=...`).join("&")}"
);
console.log(await res.json());`}</Code>
        <p className="text-xs text-gray-500">
          The agent wallet needs only USDC on Base — gas is paid by the facilitator (x402 is
          gasless for the payer).
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">Errors, and when you are charged</h2>
        <p className="text-sm text-gray-400">
          You pay for an answer, not for an attempt. When a data source does not reply and the result would be
          &quot;unknown&quot;, the call ends with a 502 and your payment is not taken.
        </p>
        <ul className="flex flex-col gap-1 text-sm text-gray-400">
          {Object.entries(ERROR_CODES).map(([code, meaning]) => (
            <li key={code}>
              <code className="codechip">{code}</code> {meaning}
            </li>
          ))}
        </ul>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">2b. Or prepay credits — no signature per call</h2>
        <p className="text-sm text-gray-400">
          Pay once with x402 on <code className="codechip">buy-credits</code> (tier ={" "}
          {TIER_IDS.map((tier, index) => (
            <span key={tier}>
              {index > 0 ? ", " : ""}
              <code className="codechip">{tier}</code>
            </span>
          ))}) and get a
          bearer token. Later calls send it as a header and debit the balance — no wallet, no
          signing, no settlement latency per call:
        </p>
        <Code>{`// one-time (needs a wallet): pay the pack via x402
const buy = await fetchWithPay("${SITE_URL}/api/x402/buy-credits?tier=1");
const { data } = await buy.json(); // data.creditToken = "ck_…" — shown ONCE, store it

// every later call: just a header, no wallet involved
const res = await fetch(
  "${SITE_URL}/api/x402/token-risk?address=0x4ed4…efed",
  { headers: { "x-credit-token": "ck_…" } }
); // response header x-credit-balance = remaining cents`}</Code>
        <p className="text-xs text-gray-500">
          One settlement mints the pack ({BONUS_TEXT} carry a bonus); after that the agent runs
          walletless. Balance lasts 180 days. Standard x402 clients refuse a single payment above $1, so
          for a larger pack raise that limit first:{" "}
          <code className="codechip">{`client.setSpendControls({ maxAmountPerPayment: "$5" })`}</code>.
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">2c. Agents on Ethereum</h2>
        <p className="text-sm text-gray-400">
          Per-call x402 on Ethereum L1 costs more in gas than a $0.03–$0.04 call. Instead, pay{" "}
          <strong>once</strong> with a plain ERC-20 <strong>USDC or USDT</strong> transfer (min $1) on
          Ethereum mainnet (<code className="codechip">eip155:1</code>), sign{" "}
          <code className="codechip">&quot;x402 Bazaar: claim Ethereum credits for &lt;txHash in lowercase&gt;&quot;</code>{" "}
          with the same wallet, and <code className="codechip">POST /api/credits/ethereum</code> to receive an{" "}
          <code className="codechip">x-credit-token</code>. Every later call (including{" "}
          <code className="codechip">eth-safe-swap</code>) spends zero gas and needs no per-call signature. Web UI:{" "}
          <a className="page-link" href="/credits/ethereum">
            /credits/ethereum
          </a>
          . Building an AI wallet or bot platform? See{" "}
          <a className="page-link" href="/partners">
            /partners
          </a>{" "}
          (<code className="codechip">GET /api/partner-kit</code>).
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">2d. Agents on NEAR</h2>
        <p className="text-sm text-gray-400">
          <strong>Chain Signatures:</strong> a NEAR account can control an EVM address and sign the
          x402 payment on Base directly — the standard flow above, signed through the NEAR MPC
          signer. The derived address needs USDC on Base; gas is paid by the facilitator.
        </p>
        {nearCreditsOn() && (
          <>
            <p className="text-sm text-gray-400">
              <strong>No USDC on Base?</strong> Buy a credit pack with any asset NEAR Intents routes
              (NEAR, USDC on NEAR, BTC, SOL, …). It is swapped to USDC on Base and you get the same{" "}
              <code className="codechip">x-credit-token</code> as above:
            </p>
            <Code>{`// 1. create an order — returns depositAddress, amountIn, orderId, orderSecret
const order = await (await fetch("${SITE_URL}/api/credits/near/quote", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ tier: "5", originAsset: "nep141:wrap.near", refundTo: "you.near" }),
})).json();

// 2. send order.pay.amountIn of your asset to order.pay.depositAddress

// 3. poll until SUCCESS — the response carries creditToken ("ck_…")
const s = await (await fetch(
  "${SITE_URL}/api/credits/near/status?orderId=" + order.orderId,
  { headers: { "x-order-secret": order.orderSecret } }
)).json();`}</Code>
            <p className="text-xs text-gray-500">
              Quoted as an exact output, so the swap cost is on the payer and any unused input is
              refunded by NEAR Intents. Polling again after success returns the same token.
            </p>
          </>
        )}
      </section>

      <section id="tempo" className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">2e. Agents on Tempo</h2>
        <p className="text-sm text-gray-400">
          The same services at the same prices, paid in <strong>USDC.e on Tempo</strong> over{" "}
          <a className="page-link" href="https://mpp.dev" target="_blank" rel="noreferrer">MPP</a>. Call{" "}
          <code className="codechip">/api/mpp/&lt;service&gt;</code> instead of{" "}
          <code className="codechip">/api/x402/&lt;service&gt;</code>; the client pays and retries by itself:
        </p>
        <Code>{tempoSnippet(`${SITE_URL}/api/mpp/web-search?query=tempo+stablecoin`)}</Code>
        <p className="text-xs text-gray-500">
          The transfer is sent only after the service has answered: errors and refusals are not charged.
          Tempo&apos;s network fee, far below a cent, is on the payer. Every service except <code className="codechip">buy-credits</code>. This route has no free call
          and takes no credit token; for those use <code className="codechip">/api/x402</code>.
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">3. Use as MCP tools (easiest)</h2>
        <p className="text-sm text-gray-400">
          Every service appears as a tool via the published{" "}
          <a
            className="page-link"
            href="https://www.npmjs.com/package/x402-bazaar-mcp"
            target="_blank"
            rel="noreferrer"
          >
            x402-bazaar-mcp
          </a>{" "}
          package — the same config works everywhere. No code to write:
        </p>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {["Cursor", "Cline", "Windsurf", "VS Code", "Coinbase AgentKit", "any MCP client"].map((h) => (
            <span key={h} className="rounded-full border border-base-line bg-white/5 px-2 py-0.5 text-gray-300">{h}</span>
          ))}
        </div>
        <Code>{`{
  "mcpServers": {
    "x402-bazaar": {
      "command": "npx",
      "args": ["-y", "x402-bazaar-mcp"],
      "env": { "X402_CREDIT_TOKEN": "ck_YOUR_CREDIT_TOKEN" }
    }
  }
}`}</Code>
        <p className="text-xs text-gray-500">
          Add to your client&apos;s MCP config (per-host file paths in the{" "}
          <a
            className="page-link"
            href="https://github.com/sukrutkrdg/x402-bazaar-mcp#readme"
            target="_blank"
            rel="noreferrer"
          >
            README
          </a>
          ), restart, and the tools appear. With no env at all it runs on the free tier;
          set <code className="codechip">X402_CREDIT_TOKEN</code> (from buy-credits, recommended) or{" "}
          <code className="codechip">AGENT_PRIVATE_KEY</code> (Base wallet with USDC — the key never
          leaves your machine) for paid calls. Also on the official MCP Registry.
        </p>
        <p className="text-xs text-gray-500">
          Once bound, tell your agent to <strong className="text-gray-300">bind these first</strong>:{" "}
          <code className="codechip">x402_seller_check</code> (before paying an endpoint),{" "}
          <code className="codechip">agent_pay_gate</code> (before sending USDC),{" "}
          <code className="codechip">pre_trade_gate</code> (any token),{" "}
          <code className="codechip">b20_gate</code> (Base-native B20 tokens, one of a {b20Count}-tool
          suite), <code className="codechip">sign_guard</code> (before signing a tx).
        </p>
        {/* The emerging gap the whole agentic-payments space has: x402 proves
            payment, not trust. These two answer it, so they lead the page now. */}
        <div className="page-panel flex flex-col gap-2">
          <div className="page-section-title"><ShieldCheck size={17} aria-hidden="true" /> Agent-payment trust — the half x402 drops</div>
          <p className="text-xs leading-relaxed text-gray-300">
            x402 proves a payment settled; it does not prove the payee is real. An agent handed a URL
            pays blind, and the wallet on the other side may be a service or a burner that takes the
            USDC and vanishes. Two checks close that gap:
          </p>
          <ul className="flex flex-col gap-1 text-xs leading-relaxed text-gray-300">
            <li>
              <code className="codechip">x402-seller-check</code> — before paying an endpoint: is the URL a
              well-formed 402 resource, does the price match, is the <code className="codechip">payTo</code>{" "}
              sanctioned, a fresh burner, or a mismatch vs what you expected. GO/WARN/STOP.
            </li>
            <li>
              <code className="codechip">agent-pay-gate</code> — before sending USDC to any address: an
              amount-aware recipient screen (OFAC, identity, fresh-address age); a throwaway address
              receiving real size is a STOP. <code className="codechip">near-agent-gate</code> is the
              NEAR counterpart.
            </li>
            <li>
              <code className="codechip">agent-reputation</code> — the payer side: is a wallet a real
              repeat customer or a one-shot sampler, from its USDC history.
            </li>
            <li>
              <code className="codechip">wallet-drain-watch</code> — your own agent wallet's whole
              drain surface in one verdict: 7702 delegation, Base Account spend permissions, and
              ERC-20 approvals.
            </li>
            <li>
              <code className="codechip">know-your-agent</code> — the identity half: Coinbase
              verification, Basename and track record into one recognised/named/anonymous verdict.{" "}
              <code className="codechip">mev-guard</code> scores a swap's sandwich exposure and returns
              a protected-execution plan; <code className="codechip">x402-market-intel</code> reads the
              Bazaar's own demand (30-day calls/payers) for any capability.
            </li>
          </ul>
        </div>
        <p className="text-xs text-gray-500">
          Holding tokenized equities? <code className="codechip">b20_safety</code> covers every one of
          Coinbase&apos;s on Base and answers &ldquo;is this the real one&rdquo; from the
          transfer-policy administrator on chain instead of a hardcoded address list — a lookalike
          can copy the ticker, the name and a <code className="codechip">0xb200…</code> vanity
          address, but not the policy admin. It reports holder-eligibility gating and gated mint as
          the regulated shape they are, not as danger.
        </p>
        <p className="text-xs text-gray-500">
          Prefer to build your own? See the{" "}
          <a
            className="page-link"
            href="https://github.com/sukrutkrdg/402/tree/main/examples"
            target="_blank"
            rel="noreferrer"
          >
            examples folder
          </a>{" "}
          for a direct <code className="codechip">@x402/fetch</code> caller and a custom AgentKit action.
        </p>
      </section>

      <section className="page-section flex flex-col gap-3">
        <h2 className="page-section-title">Available services</h2>
        <div className="card divide-y divide-base-line/60">
          {SERVICES.filter((s) => !s.hidden).map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
<div className="flex items-center gap-2 truncate text-sm font-medium">
                    <ServiceIcon category={s.category} id={s.id} size={14} />
                    <span className="truncate">{s.name}</span>
                  </div>
                <div className="truncate font-mono text-[11px] text-gray-500">/api/x402/{s.id}</div>
              </div>
              <span className="font-mono text-xs text-emerald-300">{s.price}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
