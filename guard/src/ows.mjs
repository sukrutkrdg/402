/**
 * Open Wallet Standard adapter: the guard's rules as an OWS "executable" policy.
 *
 * OWS keeps the key and does the signing. Before it signs for an agent it starts a
 * program, writes the request to its stdin and reads { allow, reason } from its
 * stdout. Any failure is a denial. OWS signs the exact bytes it was given, so
 * anything that could be read in two ways is refused here.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseTransaction, serializeTransaction } from "viem";
import { evmChain } from "./evm.mjs";
import { createGuard } from "./guard.mjs";
import { loadPolicy, lower, only } from "./policy.mjs";
import { openStore, requestId } from "./store.mjs";
import { tokenVerdict } from "./token-check.mjs";

const DAY = 86_400;
const DEADLINE_MS = 4_000; // OWS kills the program after 5 seconds
const VERDICT_MS = 2_000;

const deny = (reason) => ({ allow: false, reason });
class Unreadable extends Error {}
const bad = (reason) => { throw new Unreadable(reason); };

export function loadOwsConfig(raw) {
  only(raw, ["wallet", "policy", "rpcUrl", "priceRpcUrl", "dir", "creditToken"], "config");
  const policy = loadPolicy(raw.policy);
  if (policy.solana) throw new Error("config.policy: the Open Wallet Standard adapter covers EVM chains only");
  if (policy.x402?.requireSeller) throw new Error("policy.x402.requireSeller: OWS does not pass on which site a payment is for, so every x402 payment would be refused");
  if (typeof raw.rpcUrl !== "string") throw new Error("config.rpcUrl: missing");
  return { ...raw, policy, wallet: lower(raw.wallet, "config.wallet"), dir: raw.dir ?? join(homedir(), ".402-guard") };
}

/** The unsigned transaction OWS will hash, only if there is exactly one way to read it. */
function readTransaction(rawHex) {
  const hex = `0x${String(rawHex).replace(/^0x/, "").toLowerCase()}`;
  let tx;
  let again;
  try {
    tx = parseTransaction(hex);
    again = serializeTransaction(tx);
  } catch {
    bad("the transaction could not be read");
  }
  if (tx.r !== undefined || tx.s !== undefined || again !== hex) bad("the transaction is not a standard unsigned one");
  if (!["legacy", "eip2930", "eip1559"].includes(tx.type)) bad(`transactions of type ${tx.type} are not allowed`);
  if (tx.accessList?.length) bad("access lists are not allowed");
  if (tx.chainId === undefined) bad("the transaction names no chain, so it could be used on any");
  const fee = tx.maxFeePerGas ?? tx.gasPrice;
  // The guard cannot lower the fee here, so it must be stated and is checked as given.
  if (!tx.gas || !fee) bad("the transaction must state its gas and its gas price");
  return {
    ...(tx.to ? { to: tx.to } : {}),
    data: tx.data ?? "0x",
    value: tx.value ?? 0n,
    gas: tx.gas,
    ...(tx.maxFeePerGas ? { maxFeePerGas: tx.maxFeePerGas } : { gasPrice: tx.gasPrice }),
    chainId: tx.chainId,
  };
}

/** The text is signed as it is, so a repeated key or an odd number must not slip through. */
function readTypedData(raw) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    bad("the typed data could not be read");
  }
  const flat = (text) => text.replace(/\s/g, "");
  if (flat(JSON.stringify(value)) !== flat(raw)) bad("the typed data is not in plain form");
  if (!Array.isArray(value?.types?.EIP712Domain)) bad("the typed data does not describe its domain");
  return value;
}

const text = (_key, v) => (typeof v === "bigint" ? v.toString() : v);

/** The guard request for one OWS context, and the part of it the owner approves. */
function toRequest(context, wallet) {
  const kind = context.request_type;
  if (kind === "sign_transaction") {
    const tx = readTransaction(context.transaction?.raw_hex);
    // An approval covers what the transaction does. Nonce and fee may change by the time it is sent again.
    return { request: { method: "eth_sendTransaction", params: [tx] }, approve: { to: tx.to, data: tx.data, value: tx.value } };
  }
  if (kind === "sign_typed_data") {
    const typed = readTypedData(context.typed_data?.raw_json);
    return { request: { method: "eth_signTypedData_v4", params: [wallet, typed] }, approve: typed };
  }
  if (kind === "sign_message") return { request: { method: "personal_sign", params: [`0x${String(context.transaction?.raw_hex).replace(/^0x/, "")}`, wallet] }, approve: context.transaction?.raw_hex };
  return bad(`${String(kind).slice(0, 40)} is never allowed`);
}

/**
 * OWS starts a new program for every request, so several can run at once and the
 * guard's own queue does not help. Each one writes its amount down first and adds
 * up everybody's afterwards: two that do not fit together both see each other, and
 * at least the later one steps back. The limit can be reached early, never passed.
 */
function openSharedStore({ dir, wallet, policy, approvalKey }) {
  const base = openStore(dir);
  const folder = join(dir, `ows-${policy.chainId}-${wallet}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let approved = false;
  const rows = (now) => {
    const found = [];
    for (const name of readdirSync(folder)) {
      const m = /^(\d+)-(payments|x402|swaps)-(\d+)-[0-9a-f]{16}$/.exec(name);
      if (!m) continue;
      if (Number(m[1]) > now - DAY) found.push({ bucket: m[2], usd: BigInt(m[3]) });
      else rmSync(join(folder, name), { force: true });
    }
    return found;
  };
  const spent = (now) => {
    const total = { payments: 0n, x402: 0n, swaps: 0n };
    for (const r of rows(now)) total[r.bucket] += r.usd;
    return total;
  };
  return {
    spent,
    isApproved: (_request, now) => (approved = base.isApproved(approvalKey, now)),
    hold: (_request, reason, now) => base.hold(approvalKey, reason, now),
    record({ bucket, usd }, now) {
      // The amount is in the name, so a half-written record cannot exist.
      const mine = join(folder, `${now}-${bucket}-${usd}-${randomBytes(8).toString("hex")}`);
      writeFileSync(mine, "", { mode: 0o600, flag: "wx" });
      if (!approved && spent(now)[bucket] > policy[bucket].dailyUsd) {
        rmSync(mine, { force: true });
        bad("another request just used the rest of the 24-hour limit");
      }
    },
    /** Renaming works for one program only, so one approval cannot serve two. */
    use() {
      const id = requestId(approvalKey);
      const taken = join(folder, `used-${randomBytes(8).toString("hex")}`);
      try {
        renameSync(join(dir, "approved", id), taken);
      } catch {
        bad("this approval was just used");
      }
      rmSync(taken, { force: true });
      base.deny(id);
    },
  };
}

/**
 * Decides one OWS PolicyContext. Never throws: the answer is always a PolicyResult.
 * @param {any} context
 * @param {{ clock?: () => number, verdict?: (...args: any[]) => Promise<string> }} [options]
 * @returns {Promise<{ allow: boolean, reason?: string }>}
 */
export async function owsDecision(context, { clock, verdict = tokenVerdict } = {}) {
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => done(deny("402-guard: no answer in time, try again")), DEADLINE_MS); });
  try {
    return await Promise.race([judge(context, { clock, verdict }), late]);
  } catch (err) {
    return deny(`402-guard: ${err instanceof Error ? (err.shortMessage ?? err.message) : "the request could not be read"}`);
  } finally {
    clearTimeout(timer);
  }
}

async function judge(context, { clock, verdict }) {
  const config = loadOwsConfig(context?.policy_config);
  const { policy, wallet } = config;
  // Reading a balance signs nothing.
  if (context.request_type === "read_balance") return { allow: true };
  if (context.chain_id !== `eip155:${policy.chainId}`) return deny(`402-guard: the policy is for eip155:${policy.chainId}, not ${String(context.chain_id).slice(0, 40)}`);

  const { request, approve } = toRequest(context, wallet);
  const approvalKey = JSON.parse(JSON.stringify({ method: "ows", params: [context.request_type, wallet, policy.chainId, approve] }, text));
  const chain = { ...evmChain({ policy, account: { address: wallet }, rpcUrl: config.rpcUrl, dryRun: true }), sign: async () => "allowed" };
  const guard = createGuard({
    policy,
    chain,
    store: openSharedStore({ dir: config.dir, wallet, policy, approvalKey }),
    rpcUrl: config.rpcUrl,
    priceRpcUrl: config.priceRpcUrl,
    creditToken: config.creditToken,
    ...(clock ? { clock } : {}),
    // No answer in time counts as no verdict, and then the owner decides.
    verdict: (...args) => Promise.race([verdict(...args), new Promise((done) => setTimeout(done, VERDICT_MS, "unknown").unref())]),
  });
  const d = await guard.request(request);
  if (d.action === "allow") return { allow: true };
  if (d.action === "hold") return deny(`402-guard: waiting for the owner (${d.reason}). Owner: 402-guard approve ${d.approvalId}`);
  return deny(`402-guard: ${d.reason}`);
}

/**
 * The policy file for `ows policy create --file`.
 * @param {{ policy: any, wallet: string, rpcUrl: string, executable: string, priceRpcUrl?: string, dir?: string, creditToken?: string, now?: Date }} options
 */
export function owsPolicyFile({ policy, wallet, rpcUrl, priceRpcUrl, dir, creditToken, executable, now = new Date() }) {
  const config = Object.fromEntries(Object.entries({ wallet, policy, rpcUrl, priceRpcUrl, dir, creditToken }).filter(([, v]) => v !== undefined));
  const loaded = loadOwsConfig(config); // a mistake shows up here, not at the first signature
  return {
    id: `402-guard-${loaded.policy.chainId}`,
    name: "402 Guard",
    version: 1,
    created_at: now.toISOString(),
    rules: [{ type: "allowed_chains", chain_ids: [`eip155:${loaded.policy.chainId}`] }],
    executable,
    config,
    action: "deny",
  };
}
