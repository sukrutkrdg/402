/**
 * One paid x402 call to a 402.com.tr endpoint, printing the JSON answer.
 *   node scripts/paid-call.mjs "/api/x402/stock-safe-swap?sell=NVDA&buy=USDC&amount=0.05&taker=0x…&notUsPerson=1"
 * SECURITY: the key is read from env/.env.local and never printed.
 */
import { readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

const HOST = process.env.HOST || "https://402.com.tr";
let key = process.env.BASE_PAYER_KEY;
if (!key) {
  const env = Object.fromEntries(
    readFileSync(new URL("../.env.local", import.meta.url), "utf8")
      .split(/\r?\n/).filter((l) => l.includes("="))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }),
  );
  key = env.BUYER_PRIVATE_KEY;
}
if (!key) { console.error("No key"); process.exit(1); }
const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
const pub = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || undefined) });
const client = new x402Client();
registerExactEvmScheme(client, { signer: { ...account, readContract: pub.readContract.bind(pub) } });
const payFetch = wrapFetchWithPayment(fetch, client);
const res = await payFetch(HOST + process.argv[2]);
const body = await res.text();
console.log(JSON.stringify({ status: res.status, payer: account.address, paymentResponse: res.headers.get("x-payment-response") || res.headers.get("payment-response") || null }));
console.log(body);
