/**
 * Agent stock test — does what an agent's stock_safe_swap tool does, end to end:
 *   1. pays $0.05 over x402 for /api/x402/stock-safe-swap (eligibility → stock
 *      checks → price vs reference → guarded LiFi transaction)
 *   2. re-checks the transaction on this side (LiFi Diamond, this wallet, Base,
 *      payout to this wallet, approval only for the Diamond, no ETH)
 *   3. only with --send: approves the exact amount and sends the swap, then
 *      prints the BaseScan links.
 *
 *   node scripts/agent-stock-test.mjs                          # dry run: 2 USDC → NVDA
 *   node scripts/agent-stock-test.mjs --amount 2 --send        # real buy, signed here
 *   node scripts/agent-stock-test.mjs --sell NVDA --buy USDC --amount 0.01 --send   # sell back
 *
 * Coinbase's tokenized stocks are not offered to US persons: this sends
 * notUsPerson=1, so run it only if that is true for you.
 * The key comes from BASE_PAYER_KEY or .env.local BUYER_PRIVATE_KEY; never printed.
 */
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, encodeFunctionData, erc20Abi } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

const PROOF = process.env.PROOF_DIR || join(homedir(), "Desktop", "402-proof", new Date().toISOString().slice(0, 10));
mkdirSync(PROOF, { recursive: true });
const LOG = join(PROOF, `agent-stock-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.log`);
const _log = console.log;
console.log = (...a) => { _log(...a); appendFileSync(LOG, a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ").split("\n").map((l) => `[${new Date().toISOString()}] ${l}`).join("\n") + "\n"); };
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEND = process.argv.includes("--send");
const SELL = arg("sell", "USDC"), BUY = arg("buy", "NVDA"), AMOUNT = arg("amount", "2");
const HOST = process.env.HOST || "https://402.com.tr";
const DIAMOND = "0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae"; // LiFi Diamond on Base

let key = process.env.BASE_PAYER_KEY;
if (!key) {
  const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
  key = env.split(/\r?\n/).find((l) => l.startsWith("BUYER_PRIVATE_KEY="))?.slice(18).replace(/^"|"$/g, "");
}
if (!key) throw new Error("No key: set BASE_PAYER_KEY or BUYER_PRIVATE_KEY in .env.local");
const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain: base, transport: http() });
const wallet = createWalletClient({ account, chain: base, transport: http() });

const client = new x402Client();
registerExactEvmScheme(client, { signer: { ...account, readContract: pub.readContract.bind(pub) } });
const paidFetch = wrapFetchWithPayment(fetch, client);

console.log(`proof log: ${LOG}`);
console.log(`agent wallet ${account.address}\nask stock-safe-swap: sell ${AMOUNT} ${SELL} → buy ${BUY}${SEND ? "  (SEND mode)" : "  (dry run)"}\n`);

async function ask() {
  const qs = new URLSearchParams({ sell: SELL, buy: BUY, amount: AMOUNT, taker: account.address, notUsPerson: "1" });
  const t0 = Date.now();
  const res = await paidFetch(`${HOST}/api/x402/stock-safe-swap?${qs}`);
  const body = await res.json().catch(() => ({}));
  const d = body.data ?? body;
  appendFileSync(LOG.replace(/\.log$/, ".json"), JSON.stringify({ at: new Date().toISOString(), status: res.status, sig: Object.fromEntries([...res.headers].filter(([k]) => k.startsWith("x-sig"))), body }, null, 1) + "\n");
  console.log(`HTTP ${res.status} in ${Date.now() - t0} ms, paid $0.05 over x402`);
  if (!res.ok) { console.log(JSON.stringify(body, null, 1).slice(0, 800)); process.exit(1); }
  console.log(`decision: ${d.decision} — ${d.reason}`);
  for (const c of d.checks ?? []) console.log(`  ${c.ok ? "✓" : "✗"} ${c.rule}${c.detail ? ` — ${c.detail}` : ""}`);
  if (d.decision !== "GO") { console.log("\nSTOP: no transaction was returned, nothing to sign."); process.exit(0); }

  const tx = d.transaction, me = account.address.toLowerCase();
  const problems = [];
  if (String(tx.to).toLowerCase() !== DIAMOND) problems.push(`unknown target ${tx.to}`);
  if (String(tx.from).toLowerCase() !== me) problems.push("tx.from is not this wallet");
  if (Number(tx.chainId) !== 8453) problems.push("not Base");
  if (!String(tx.data).toLowerCase().includes(me.slice(2))) problems.push("payout to this wallet not found in calldata");
  if (BigInt(tx.value ?? 0) !== 0n) problems.push("sends ETH");
  if (d.needsApproval && d.needsApproval.spender.toLowerCase() !== DIAMOND) problems.push("approval for an unknown spender");
  console.log(`\nroute: ${d.quote.router} · out ${d.quote.out} ${d.quote.outToken} (min ${d.quote.outMin}) · ${d.quote.deviationBps} bps vs reference (${d.quote.reference?.source})`);
  if (problems.length) { console.log("REFUSED on this side:", problems.join("; ")); process.exit(1); }
  console.log("client-side checks: LiFi Diamond ✓ wallet ✓ Base ✓ payout-to-me ✓ no ETH ✓ approval ✓");
  return d;
}

let d = await ask();
if (!SEND) { console.log("\nDry run: add --send to approve + trade for real."); process.exit(0); }

if (d.needsApproval) {
  const h = await wallet.sendTransaction({ to: d.needsApproval.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [d.needsApproval.spender, BigInt(d.needsApproval.amountBaseUnits)] }) });
  await pub.waitForTransactionReceipt({ hash: h });
  console.log(`approve (exact ${AMOUNT} ${SELL}): https://basescan.org/tx/${h}`);
  console.log("\nasking stock-safe-swap again for a fresh transaction after the approval…");
  d = await ask();
}
const tx = d.transaction;
const h = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), ...(tx.gas ? { gas: BigInt(tx.gas) } : {}) });
const r = await pub.waitForTransactionReceipt({ hash: h });
console.log(`trade ${r.status}: https://basescan.org/tx/${h}`);
