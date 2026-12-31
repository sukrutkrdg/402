import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { PageHero } from "@/components/ui/PageHero";
import { pageMetadata } from "@/lib/page-metadata";
import { RulesBuilder } from "./RulesBuilder";

export const metadata = pageMetadata({
  path: "/guard",
  title: "402 Guard: a safety lock for your AI agent's wallet — x402 Bazaar",
  description:
    "A free, open-source program that holds your AI agent's wallet key on your own computer and signs only what your policy allows. 14 EVM chains, X Layer and Solana.",
});

const GUIDE = "https://github.com/sukrutkrdg/402/tree/main/guard#readme";
const NPM = "https://www.npmjs.com/package/402-guard";

const ANSWERS = [
  { badge: "badge-success", label: "Signed", text: "The request fits your policy. For example, 10 USDC to a shop on your list." },
  { badge: "badge-warning", label: "Held", text: "It is over a limit you set. It waits until you approve or deny it in your terminal." },
  { badge: "badge-danger", label: "Refused", text: "Your policy does not allow it. For example, a payment to a stranger, or an approval for an unknown contract." },
];

const RULES = [
  ["Payments", "Only to the addresses you list, up to a limit per payment and per 24 hours."],
  ["x402 payments", "Small payments to paid APIs, with their own limits. These can go to any service, so keep the limits low."],
  ["Seller's wallet", "When a site your agent paid before asks for the money at another wallet, the payment waits for you. The agent has to name the site it pays."],
  ["Swaps", "Through LCX Liberty DEX, 0x and Uniswap on supported EVM chains, and Jupiter on Solana. The worst result is compared with a market price before signing."],
  ["Tokenized stocks", "13 Coinbase stocks on Base, swapped through LiFi. Refused when the US market is closed, the token is paused or its price is stale."],
  ["Approvals", "Only for contracts you list, and never unlimited."],
  ["New tokens", "Before buying a token you have not marked as trusted, it asks 402.com.tr for a signed verdict. This check is paid from prepaid credit; without credit, the purchase waits for you."],
];

const TRIED = [
  ["Base: payment to a listed address", "https://basescan.org/tx/0x8e1f77bd95537b81b612bdc64d31d8c0e56334e5f2b36e5e11620f3bb9b1fdd1"],
  ["Base: swap through LCX Liberty DEX", "https://basescan.org/tx/0x09f2eccdf221012160465a71f3cdb399085ffd8d9d42471bc5a2f8011b6be195"],
  ["Base: payment over the limit, sent after the owner approved it", "https://basescan.org/tx/0x181ec009df74714b5f781e0b9743d7cac3433e52f87cf3ae944703a88c2d0a75"],
  ["Solana: payment to a listed address", "https://solscan.io/tx/CbtRF2uK9PRjUQzaHskFLBRrtpQqjQsDh9KX4GaLjS2WCUX6Ghb7ZdUGCBmHWqfV3tXGcnbbL7eNngUNx6Psib5"],
  ["Solana: swap through Jupiter", "https://solscan.io/tx/4mhZby2KP7U9QsL4xCFXjAVsQQtqy4BqNmbXzkaHAxASvy5zt5swsWkh92c4wEAT6HyKBFch9S7kjwKV1VpiwDqW"],
];

const INSTALL = `npm install -g 402-guard
402-guard try`;

const START_UNIX = `export GUARD_KEY_FILE=/path/to/key
export GUARD_ACCESS_TOKEN=$(node -p "crypto.randomUUID()")
export GUARD_RPC_URL=https://mainnet.base.org
402-guard start --policy my-policy.json --dry-run`;

const START_WINDOWS = `$env:GUARD_KEY_FILE = "C:\\path\\to\\key"
$env:GUARD_ACCESS_TOKEN = node -p "crypto.randomUUID()"
$env:GUARD_RPC_URL = "https://mainnet.base.org"
402-guard start --policy my-policy.json --dry-run`;

const APPROVE = `402-guard held
402-guard approve <id>
402-guard deny <id>`;

const OWS = `export GUARD_RPC_URL=https://mainnet.base.org
402-guard ows --policy my-policy.json --wallet 0xYourOwsWalletAddress
ows policy create --file ows-policy.json
ows key create --name my-agent --wallet my-wallet --policy 402-guard-8453`;

const AGENT_EVM = `import { createWalletClient, erc20Abi, http, parseUnits } from "viem";
import { base } from "viem/chains";

const wallet = createWalletClient({
  account: "0xYourAgentWallet", // the address only, never the key
  chain: base,
  transport: http("http://127.0.0.1:8402", {
    fetchOptions: { headers: { authorization: \`Bearer \${process.env.GUARD_ACCESS_TOKEN}\` } },
  }),
});

await wallet.writeContract({
  address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", // USDC on Base
  abi: erc20Abi,
  functionName: "transfer",
  args: ["0xAnAddressOnYourList", parseUnits("10", 6)],
});`;

const AGENT_SOLANA = `curl http://127.0.0.1:8402 \\
  -H "Authorization: Bearer $GUARD_ACCESS_TOKEN" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"guard_swap","params":[{"sell":"USDC","buy":"SOL","amount":"10"}]}'`;

const AGENT_RULES = `Your wallet is behind 402 Guard at http://127.0.0.1:8402. You do not have the key.
Send wallet requests there, with the header Authorization: Bearer <access token>.
Error -32001 means the request waits for the owner. Tell the owner, and send the
same request again after they approve it.
Error -32000 means it was refused. Report the reason. Do not look for a way around it.
For an x402 payment, add { "seller": "https://<the site you are calling>" } as the
last parameter of the signing request, so a changed wallet is noticed.`;

function External({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a className="page-link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export default function GuardPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHero
        icon={ShieldCheck}
        eyebrow="402 Guard"
        title="A safety lock for your AI agent's wallet"
        description="402 Guard runs on your own computer and holds the wallet key. Your agent asks, and the guard signs only what your policy allows. The agent never gets the key."
      >
        <div className="flex flex-wrap gap-3 py-4">
          <a className="btn btn-primary" href="#rules">Make your rules</a>
          <a className="btn btn-secondary" href="#install">Install</a>
          <a className="btn btn-secondary" href={GUIDE} target="_blank" rel="noopener noreferrer">
            Full guide on GitHub <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
        <p className="page-small page-muted">
          Free and open source (MIT). Version 0.4, with no outside audit yet: start with a wallet that holds little.
        </p>
      </PageHero>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-xl font-semibold">Every request gets one of three answers</h2>
        <ul className="flex flex-col gap-3">
          {ANSWERS.map((a) => (
            <li key={a.label} className="flex flex-col items-start gap-1 text-sm sm:flex-row sm:items-baseline sm:gap-3">
              <span className={`badge shrink-0 ${a.badge}`}>{a.label}</span>
              <span>{a.text}</span>
            </li>
          ))}
        </ul>
        <p className="text-sm">
          If someone tricks your agent with a hidden instruction, the agent can still ask for a bad payment. The guard
          checks the request itself, not the agent&apos;s reasons.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-xl font-semibold">What you decide</h2>
        <dl className="flex flex-col gap-3 text-sm">
          {RULES.map(([name, text]) => (
            <div key={name} className="grid gap-1 sm:grid-cols-[9rem_1fr] sm:gap-3">
              <dt className="font-semibold">{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm">
          Networks: Base, Ethereum, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Linea, Scroll, Unichain, Sonic,
          Berachain, World Chain, Robinhood Chain, X Layer (payments only) and Solana. One guard serves one wallet on one
          network.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-3">
        <h2 className="text-xl font-semibold">See it in a minute</h2>
        <video className="w-full rounded-xl" controls muted playsInline preload="none" poster="/guard/demo.jpg" width={1280} height={720} aria-label="Walkthrough of 402 Guard: making the rules, then trying it in a terminal. No sound; captions are in the picture.">
          <source src="/guard/demo.mp4" type="video/mp4" />
        </video>
      </section>

      <section id="rules" className="page-panel flex scroll-mt-24 flex-col gap-4">
        <h2 className="text-xl font-semibold">Make your rules</h2>
        <p className="text-sm">
          Choose what your agent may do and download the rules file. Your agent brings the strategy; the guard keeps it
          inside these limits. Anything over a limit waits for you, and everything else is refused.
        </p>
        <RulesBuilder />
      </section>

      <section id="install" className="page-panel flex scroll-mt-24 flex-col gap-4">
        <h2 className="text-xl font-semibold">For you: set it up</h2>
        <p className="text-sm">
          You need Node.js 20.18 or newer. <code className="codechip">try</code> uses an empty throwaway wallet and sends
          nothing.
        </p>
        <CodeBlock label="1. Install and look around" code={INSTALL} />
        <p className="text-sm">
          Then <a className="page-link" href="#rules">make your rules file above</a> and move it to the folder you work in. Or
          start from an example: this writes <code className="codechip">my-policy.json</code> for Base, and you put in your
          own payees and limits.
        </p>
        <CodeBlock label="2. Or start from an example" code="402-guard init base" />
        <p className="text-sm">
          Start with <code className="codechip">--dry-run</code>, which sends no transactions, and use a test wallet.
          When the answers look right, start it without <code className="codechip">--dry-run</code>. Give the agent the same access token. Solana, World Chain and Berachain
          need one more setting; see the <External href={GUIDE}>guide</External>.
        </p>
        <CodeBlock label="3. Start it (macOS, Linux)" code={START_UNIX} />
        <CodeBlock label="3. Start it (Windows PowerShell)" code={START_WINDOWS} />
        <p className="text-sm">When a request is held, look at it and decide. An approval works once, for that exact request.</p>
        <CodeBlock label="4. Approve or deny" code={APPROVE} />
        <p className="text-sm">
          <strong>Important:</strong> run the guard as a different user, or on another machine or container. An agent that
          can open your files can read the key, and then the guard protects nothing.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-4">
        <h2 className="text-xl font-semibold">For your agent: connect it</h2>
        <p className="text-sm">
          On EVM chains the guard answers like a wallet, so the agent&apos;s code only needs a different address and the
          access token.
        </p>
        <CodeBlock label="EVM, with viem (npm install viem)" code={AGENT_EVM} />
        <p className="text-sm">On Solana the agent names the swap, and the guard gets the quote, checks it and sends it.</p>
        <CodeBlock label="Solana swap" code={AGENT_SOLANA} />
        <p className="text-sm">Add this to your agent&apos;s instructions:</p>
        <CodeBlock label="agent instructions" code={AGENT_RULES} />
      </section>

      <section id="ows" className="page-panel flex scroll-mt-24 flex-col gap-4">
        <h2 className="text-xl font-semibold">Already use an Open Wallet Standard wallet?</h2>
        <p className="text-sm">
          The <External href="https://github.com/open-wallet-standard/core">Open Wallet Standard</External> (OWS) keeps the
          key itself and can ask a program before it signs for an agent. The guard can be that program, with the same rules
          file. It then holds no key and runs no server.
        </p>
        <CodeBlock label="Add the guard to OWS (macOS, Linux)" code={OWS} />
        <p className="text-sm">
          Give your agent only the <code className="codechip">ows_key_...</code> token, never your passphrase: with the
          passphrase, OWS signs without asking any policy. EVM chains only, and a seller&apos;s changed wallet is not noticed there. We tested it with OWS 1.4.6 and an empty wallet,
          without sending anything. This is our own add-on, not an official part of OWS. The{" "}
          <External href={GUIDE}>guide</External> lists its limits.
        </p>
      </section>

      <section id="stocks" className="page-panel flex scroll-mt-24 flex-col gap-4">
        <h2 className="text-xl font-semibold">Tokenized stocks on Base</h2>
        <p className="text-sm">
          The guard compares each swap&apos;s guaranteed minimum with the stock&apos;s Chainlink price before it signs. The
          example rules allow up to $100 per swap and $500 per day; anything above waits for you.
        </p>
        <CodeBlock label="Start from the stock example" code="402-guard init base-stocks" />
        <p className="text-sm">
          These stocks are not offered to US persons, nor in some countries. The guard cannot check who you are: it starts
          only after you state in the rules file that you may hold them. No real stock trade has gone through the guard yet;
          we tested it with live prices and offers, without sending anything.
        </p>
      </section>

      <section className="page-panel flex flex-col gap-3 text-sm">
        <h2 className="text-xl font-semibold">Tried with real money</h2>
        <p>On 29 December 2026 we ran it with small amounts:</p>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {TRIED.map(([label, href]) => (
            <li key={href}><External href={href}>{label}</External></li>
          ))}
        </ul>
        <p>
          The other networks, swaps through 0x, Uniswap and LiFi, and tokenized stocks have only been tested
          without sending anything.
        </p>
      </section>

      <section className="page-panel page-panel-muted flex flex-col gap-2 text-sm">
        <h2 className="text-lg font-semibold">What it does not do</h2>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          <li>It does not simulate transactions, and it does not support smart contract wallets.</li>
          <li>An address you list can still take what your policy allows it.</li>
          <li>It trusts the swap services it uses to run their own contracts honestly.</li>
        </ul>
        <p>
          All known limits are in the <External href={GUIDE}>guide</External>. The package is{" "}
          <External href={NPM}>402-guard on npm</External>. To see who can already move a wallet&apos;s funds, use the free{" "}
          <a className="page-link" href="/wallet-check">wallet check</a>. Not financial advice.
        </p>
      </section>
    </div>
  );
}
