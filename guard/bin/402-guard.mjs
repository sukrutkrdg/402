#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { createGuard, loadPolicy, solanaChain, solanaKey, startServer } from "../src/index.mjs";
import { openStore } from "../src/store.mjs";
import { owsPolicyFile } from "../src/ows.mjs";

const HELP = `402-guard: signs for an agent, only what your policy allows.

  402-guard try             a first look: an empty throwaway wallet, nothing is sent
  402-guard init <chain>    writes my-policy.json; without a name it lists the chains
                            (base-stocks: tokenized stocks on Base)
  402-guard start --policy policy.json [--port 8402] [--dry-run]
  402-guard ows --policy policy.json --wallet 0x...
                            writes ows-policy.json, to use the guard's rules inside an
                            Open Wallet Standard wallet (EVM chains, macOS and Linux)
  402-guard held            requests waiting for you
  402-guard approve <id>    allow one, once, for 15 minutes
  402-guard deny <id>

  --dir <folder>   where records are kept (default ~/.402-guard)

Environment (start; for ows only the last three):
  GUARD_KEY_FILE       file with the wallet's private key
  GUARD_ACCESS_TOKEN   the agent sends it as "Authorization: Bearer ..."
  GUARD_RPC_URL        RPC address of your chain
  GUARD_PRICE_RPC_URL  only for Solana, Berachain and World Chain: RPC address of the
                       chain the price feeds are on ("priceChainId" in the policy)
  GUARD_CREDIT_TOKEN   optional 402.com.tr credit token for token checks
`;

const [command, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest[i + 1]; };
const fail = (message) => { console.error(message); process.exit(1); };
const now = () => Math.floor(Date.now() / 1000);

try {
  const store = () => openStore(flag("dir") ?? join(homedir(), ".402-guard"));
  if (command === "try") {
    await import("../try.mjs");
  } else if (command === "init") {
    const examples = new URL("../examples/", import.meta.url);
    const chains = readdirSync(examples).map((f) => f.replace(".json", ""));
    if (!chains.includes(rest[0])) fail(`Pick a chain: ${chains.join(", ")}`);
    if (existsSync("my-policy.json")) fail("my-policy.json is already here. Rename it first.");
    writeFileSync("my-policy.json", readFileSync(new URL(`${rest[0]}.json`, examples)));
    console.log("Wrote my-policy.json. Put in your own payees and limits.");
    if (rest[0] === "base-stocks") console.log("Tokenized stocks are not offered to US persons, nor in some countries. If you may hold them, set stocks.eligible to true.");
  } else if (command === "start") {
    const env = process.env;
    const dryRun = rest.includes("--dry-run");
    if (!flag("policy")) fail("--policy is missing");
    if (!env.GUARD_KEY_FILE) fail("GUARD_KEY_FILE is not set");
    if (!env.GUARD_ACCESS_TOKEN) fail("GUARD_ACCESS_TOKEN is not set");
    if (!env.GUARD_RPC_URL && !dryRun) fail("GUARD_RPC_URL is not set");
    const policy = loadPolicy(JSON.parse(readFileSync(flag("policy"), "utf8")));
    const key = readFileSync(env.GUARD_KEY_FILE, "utf8").trim();
    const common = { policy, rpcUrl: env.GUARD_RPC_URL, dryRun };
    let wallet;
    if (policy.solana) wallet = { chain: await solanaChain({ ...common, keyBytes: solanaKey(key) }) };
    else if (/^(0x)?[0-9a-fA-F]{64}$/.test(key)) wallet = { account: privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`) };
    else fail("GUARD_KEY_FILE does not hold a private key");
    const guard = createGuard({ ...common, ...wallet, store: store(), priceRpcUrl: env.GUARD_PRICE_RPC_URL, creditToken: env.GUARD_CREDIT_TOKEN });
    await guard.check();
    const port = Number(flag("port") ?? 8402);
    await startServer({ guard, token: env.GUARD_ACCESS_TOKEN, rpcUrl: env.GUARD_RPC_URL, port, log: (line) => console.log(new Date().toISOString(), line) });
    console.log(`Guarding ${guard.address} on ${policy.solana ? "Solana" : `chain ${policy.chainId}`} at http://127.0.0.1:${port}${dryRun ? " (dry run: no transaction is sent)" : ""}`);
  } else if (command === "ows") {
    const env = process.env;
    if (!flag("policy")) fail("--policy is missing");
    if (!flag("wallet")) fail("--wallet is missing: the EVM address of your OWS wallet");
    if (!env.GUARD_RPC_URL) fail("GUARD_RPC_URL is not set");
    if (existsSync("ows-policy.json")) fail("ows-policy.json is already here. Rename it first.");
    const file = owsPolicyFile({
      policy: JSON.parse(readFileSync(flag("policy"), "utf8")),
      wallet: flag("wallet"),
      rpcUrl: env.GUARD_RPC_URL,
      priceRpcUrl: env.GUARD_PRICE_RPC_URL,
      creditToken: env.GUARD_CREDIT_TOKEN,
      dir: resolve(flag("dir") ?? join(homedir(), ".402-guard")),
      executable: fileURLToPath(new URL("./402-guard-ows.mjs", import.meta.url)),
    });
    writeFileSync("ows-policy.json", JSON.stringify(file, null, 2), { mode: 0o600 });
    console.log(`Wrote ows-policy.json. Next:
  ows policy create --file ows-policy.json
  ows key create --name my-agent --wallet <your wallet> --policy ${file.id}`);
  } else if (command === "held") {
    const list = store().held();
    if (!list.length) console.log("Nothing is waiting.");
    for (const h of list) console.log(`${h.id}  ${new Date(h.at * 1000).toISOString()}  ${h.reason}\n${JSON.stringify(h.request, null, 2)}\n`);
  } else if (command === "approve" && rest[0]) {
    store().approve(rest[0], now());
    console.log(`Approved ${rest[0]} for 15 minutes. The agent must send the same request again.`);
  } else if (command === "deny" && rest[0]) {
    store().deny(rest[0]);
    console.log(`Denied ${rest[0]}.`);
  } else console.log(HELP);
} catch (err) {
  fail(err.message);
}
