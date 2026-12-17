/**
 * Agent swap test — does what an agent's safe_swap tool does, end to end:
 *   1. pays $0.04 over x402 for /api/x402/safe-swap (check → policy → guarded tx)
 *   2. re-checks the transaction on this side (known router, this wallet, Base,
 *      payout to this wallet in the calldata, approval only for the router)
 *   3. only with --send: approves the exact amount and sends the swap, then
 *      prints the BaseScan links.
 *
 *   node scripts/agent-swap-test.mjs                         # dry run, USDC→ETH $1
 *   node scripts/agent-swap-test.mjs --buy 0x…01             # STOP proof (honeypot)
 *   node scripts/agent-swap-test.mjs --amount 1 --send       # real swap, signed here
 *
 * The key comes from BASE_PAYER_KEY or .env.local BUYER_PRIVATE_KEY; never printed.
 */
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, http, encodeFunctionData, erc20Abi, parseUnits } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

// Proof log: every line also goes, timestamped, to ~/Desktop/402-proof/<date>/agent-swap-<time>.log
const PROOF = process.env.PROOF_DIR || join(homedir(), "Desktop", "402-proof", new Date().toISOString().slice(0, 10));
mkdirSync(PROOF, { recursive: true });
const LOG = join(PROOF, `agent-swap-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.log`);
const _log = console.log;
console.log = (...a) => { _log(...a); appendFileSync(LOG, a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ").split("\n").map((l) => `[${new Date().toISOString()}] ${l}`).join("\n") + "\n"); };
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const SEND = process.argv.includes("--send");
const SELL = arg("sell", "USDC"), BUY = arg("buy", "ETH"), AMOUNT = arg("amount", "1");
const HOST = process.env.HOST || "https://402.com.tr";
const ROUTERS = new Set([
  "0x0000000000001ff3684f28c67538d4d072c22734", // 0x AllowanceHolder
  "0x0000000000b1ae06c96ab73ff4360d7aeaab56f0", // LCX Liberty DEX router
  "0xa21cc8129ac9ed88435c67b889f66c0279bf63ce", // LCX Liberty DEX fee contract
]);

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
registerExactEvmScheme(client, { signer: account });
const paidFetch = wrapFetchWithPayment(fetch, client);

console.log(`proof log: ${LOG}`);
console.log(`agent wallet ${account.address}\nask safe-swap: sell ${AMOUNT} ${SELL} → buy ${BUY}${SEND ? "  (SEND mode)" : "  (dry run)"}\n`);
async function ask() {
const qs = new URLSearchParams({ sell: SELL, buy: BUY, amount: AMOUNT, taker: account.address, slippage: "100" });
const t0 = Date.now();
const res = await paidFetch(`${HOST}/api/x402/safe-swap?${qs}`);
const body = await res.json().catch(() => ({}));
const d = body.data ?? body;
appendFileSync(LOG.replace(/\.log$/, ".json"), JSON.stringify({ at: new Date().toISOString(), status: res.status, sig: Object.fromEntries([...res.headers].filter(([k]) => k.startsWith("x-sig"))), body }, null, 1) + "\n");
console.log(`HTTP ${res.status} in ${Date.now() - t0} ms, paid $0.04 over x402`);
if (!res.ok) { console.log(JSON.stringify(body, null, 1).slice(0, 800)); process.exit(1); }

console.log(`decision: ${d.decision} — ${d.reason}`);
console.log(`verdict:  ${d.verdict?.verdict} (${d.verdict?.confidence})`);
for (const c of d.checks ?? []) console.log(`  ${c.ok ? "✓" : "✗"} ${c.rule}${c.detail ? ` — ${c.detail}` : ""}`);
if (d.decision !== "GO") { console.log("\nSTOP: no transaction was returned, nothing to sign. ✔"); process.exit(0); }

const q = d.quote, tx = q.transaction, me = account.address.toLowerCase();
const problems = [];
if (!ROUTERS.has(String(tx.to).toLowerCase())) problems.push(`unknown router ${tx.to}`);
if (String(tx.from).toLowerCase() !== me) problems.push("tx.from is not this wallet");
if (Number(tx.chainId ?? 8453) !== 8453) problems.push("not Base");
if (!String(tx.data).toLowerCase().includes(me.slice(2))) problems.push("payout to this wallet not found in calldata");
if (q.needsApproval && !ROUTERS.has(q.needsApproval.spender.toLowerCase())) problems.push("approval for an unknown spender");
console.log(`\nroute: ${q.router} · out ${q.buy.amount} ${q.buy.symbol} (min ${q.buy.minAmount}) · fee ${q.fees?.integratorFeeBps ?? 0} bps`);
if (problems.length) { console.log("REFUSED on this side:", problems.join("; ")); process.exit(1); }
console.log("client-side checks: router ✓ wallet ✓ Base ✓ payout-to-me ✓ approval ✓");
return q;
}
let q = await ask();

if (!SEND) { console.log("\nDry run: add --send to approve + swap for real."); process.exit(0); }

if (q.needsApproval) {
  const amt = BigInt(q.sell.amountBaseUnits);
  const h = await wallet.sendTransaction({ to: q.needsApproval.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [q.needsApproval.spender, amt] }) });
  await pub.waitForTransactionReceipt({ hash: h });
  console.log(`approve (exact ${q.sell.amount} ${q.sell.symbol}): https://basescan.org/tx/${h}`);
  console.log("\nasking safe-swap again for a fresh transaction after the approval…");
  q = await ask();
}
const tx = q.transaction;
const h = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), ...(tx.gas ? { gas: BigInt(tx.gas) } : {}) });
const r = await pub.waitForTransactionReceipt({ hash: h });
console.log(`swap ${r.status}: https://basescan.org/tx/${h}`);
