/**
 * Prepaid credits (P3) — buy a balance once, spend it per-call without settling
 * x402 every time.
 *
 * WHY: every paid call today costs the buyer a signed USDC settlement (a few
 * seconds of latency + a facilitator round trip). A trading agent that fires 200
 * checks a minute wants to pay ONCE and then draw down. So we sell a prepaid pack
 * (one x402 settlement) and hand back a secret bearer token; later calls present
 * that token and we debit an integer-cent balance in KV — no per-call settlement.
 *
 * SECURITY MODEL: the credit token is a bearer capability (like a prepaid API
 * key). Whoever holds `ck_…` can spend the balance, so it's returned exactly ONCE
 * at purchase and only its hash is stored — a KV leak never reveals a spendable
 * token. Revenue is collected UP FRONT at purchase via real x402 settlement; the
 * debit path moves no money, it only draws down what was already paid. Balance is
 * integer cents (no float drift) and debited with atomic DECRBY (+refund on
 * overdraw) so concurrent calls can't double-spend. Credits require KV — with no
 * durable store the ledger fails closed (no balance = normal x402).
 */

import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  kvConfigured,
  kvGetNumber,
  kvSet,
  kvDecrBy,
  kvIncrBy,
  kvIncrByOnce,
  kvLPush,
  kvLRange,
  kvDel,
  kvSAdd,
  kvSRem,
  kvSMembers,
  kvExpire,
  kvPipeline,
  kvEval,
} from "./kv";

/**
 * Prepaid packs: pay `usd`, receive `credits`. A bigger bonus rewards bigger
 * commitment — the $50+ "loop" tiers cut the effective per-call price for the
 * high-frequency agents this rail exists for (the honest version of volume
 * demand: we reward real committed usage, we don't fund wallets to fake it).
 */
export const CREDIT_TIERS: Record<string, { usd: number; credits: number }> = {
  "0.25": { usd: 0.25, credits: 25 }, // $0.25 → 25¢ starter — lowest-commitment taste of the paid tier
  "1": { usd: 1, credits: 100 }, //  $1.00 → 100¢ (no bonus)
  "5": { usd: 5, credits: 550 }, //  $5.00 → 550¢ (+10%)
  "20": { usd: 20, credits: 2400 }, // $20.00 → 2400¢ (+20%)
  "50": { usd: 50, credits: 6500 }, //  $50 → 6500¢ (+30%) — loop pack
  "100": { usd: 100, credits: 14000 }, // $100 → 14000¢ (+40%) — heavy loop
  "250": { usd: 250, credits: 37500 }, // $250 → 37500¢ (+50%) — high-frequency: ~$0.0133/call vs $0.02
};
// What a call without tier= buys. It was "5", which no standard x402 client has
// been willing to pay since August 2026 (spend-cap.ts).
export const DEFAULT_TIER = "1";

// 180-day balance TTL — long enough to feel like money in the bank, short enough
// that abandoned balances don't accrue in KV forever.
const BALANCE_TTL = 60 * 60 * 24 * 180;

export class InvalidTierError extends Error {
  readonly status = 400;

  constructor() {
    super(`Invalid tier — choose one of: ${Object.keys(CREDIT_TIERS).join(", ")}`);
    this.name = "InvalidTierError";
  }
}

export function parseTier(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_TIER;
  if (raw.trim() !== raw) return null;
  return Object.prototype.hasOwnProperty.call(CREDIT_TIERS, raw) ? raw : null;
}

/** The x402 price string for a tier, used by the route to set the challenge amount. */
export function tierPrice(tier: string | null | undefined): string {
  const parsed = parseTier(tier);
  if (!parsed) throw new InvalidTierError();
  const t = CREDIT_TIERS[parsed];
  return `$${t.usd.toFixed(2)}`;
}

const keyFor = (token: string) => `credit:${createHash("sha256").update(token).digest("hex").slice(0, 24)}`;

/**
 * The books for the prepaid rail, kept apart from ordinary call counting.
 *
 * A credit spend logs as a paid call, which is true, but no money moves at that
 * moment — it moved when the pack was bought. So the usual counters show credit
 * traffic as revenue-earning calls while revenue stays flat, and the prepaid
 * business is invisible between the two. These five numbers are what a person
 * actually needs: what we sold, what we owe, and what has been drawn down.
 *
 * Deliberately separate keys rather than a dimension on `usage:` — this is a
 * liability ledger (unspent credit is money we have taken and not yet earned),
 * and it should not be resettable by anything that resets call statistics.
 */
const LEDGER = {
  packs: "credits:packs",
  paidCents: "credits:paid:cents",
  mintedCents: "credits:minted:cents",
  spentCents: "credits:spent:cents",
  spentCalls: "credits:spent:calls",
} as const;

/**
 * What the prepaid rail has sold, drawn down, and still owes.
 *
 * `outstandingCents` is the liability: credit bought and not yet spent. It is
 * derived rather than stored so it cannot drift from the two counters it sits
 * between.
 */
export async function creditsLedger() {
  if (!kvConfigured()) return null;
  const [packs, paidCents, mintedCents, spentCents, spentCalls] = await Promise.all([
    kvGetNumber(LEDGER.packs),
    kvGetNumber(LEDGER.paidCents),
    kvGetNumber(LEDGER.mintedCents),
    kvGetNumber(LEDGER.spentCents),
    kvGetNumber(LEDGER.spentCalls),
  ]);
  return {
    packsSold: packs,
    paidUsd: +(paidCents / 100).toFixed(2),
    /** Includes the prepay bonus, so this exceeds paidUsd on the $5 and $20 tiers. */
    creditedUsd: +(mintedCents / 100).toFixed(2),
    spentUsd: +(spentCents / 100).toFixed(2),
    spentCalls,
    /** Money taken and not yet earned. Falls as customers call; does not fall when they don't. */
    outstandingUsd: +((mintedCents - spentCents) / 100).toFixed(2),
    /** Share of sold credit that has actually been used — the one number that says whether the rail works. */
    drawdownPct: mintedCents > 0 ? +((spentCents / mintedCents) * 100).toFixed(1) : 0,
  };
}

/** Does this look like a token we could have minted? A cheap shape check, with no
 *  KV round trip — enough to decide how to meter a caller before spending one. */
export const isCreditTokenShape = (token: string) => /^ck_[0-9a-f]{36}$/.test((token || "").trim());

/**
 * A stable, non-reversible handle for a token — safe to use as a rate-limit or
 * log key, because it never puts a spendable bearer value in either.
 */
export const creditHandle = (token: string) =>
  createHash("sha256").update((token || "").trim()).digest("hex").slice(0, 24);

/**
 * Handler for the `buy-credits` service. Runs only AFTER x402 payment is verified
 * (the service is noFreeTier, so it never serves free), so minting a balance here
 * means the buyer has paid. Returns the bearer token exactly once.
 */
export async function buyCredits(params: Record<string, string>) {
  const tier = parseTier(params.tier);
  if (!tier) throw new InvalidTierError();
  const pack = CREDIT_TIERS[tier];
  // Not booked here: this runs BEFORE x402 settles the payment. The route books
  // the sale (bookCreditSale) once settlement succeeds, and voids the balance
  // (voidCredits) when it does not — see the buy-credits block in the route.
  return mintCredits(pack.credits, pack.usd, false);
}

/** Book a pack sale in the ledger. Called only after the payment has settled. */
export async function bookCreditSale(tier: string): Promise<void> {
  const parsed = parseTier(tier);
  const pack = parsed ? CREDIT_TIERS[parsed] : null;
  if (!pack) return;
  await Promise.all([
    kvIncrBy(LEDGER.packs, 1),
    kvIncrBy(LEDGER.paidCents, Math.round(pack.usd * 100)),
    kvIncrBy(LEDGER.mintedCents, pack.credits),
  ]).catch(() => {
    /* the balance is the money; this is only the books */
  });
}

/**
 * Remove a balance minted for a payment that then failed to settle. Without
 * this, one signed authorization sent N times in parallel mints N balances —
 * one settles, the rest stay spendable in KV.
 */
export async function voidCredits(token: string): Promise<void> {
  if (!kvConfigured() || !token) return;
  await kvDel(keyFor(token));
}

/**
 * Mint a fresh credit token carrying `credits` cents. The single place that can
 * create spendable balance, so every purchase rail funnels through here.
 *
 * Callers MUST have confirmed payment first — this function does not check.
 */
export async function mintCredits(credits: number, paidUsd: number, sale = true) {
  if (!kvConfigured()) throw new Error("Credits unavailable: durable storage not configured");
  if (!Number.isInteger(credits) || credits <= 0) throw new Error("Invalid credit amount");

  const token = `ck_${randomBytes(18).toString("hex")}`;
  const set = await kvIncrBy(keyFor(token), credits); // create/topup atomically
  // A null here means the ledger write did NOT happen (KV unreachable). Throwing
  // makes the response ≥400 so withX402 never settles — the one path that mints
  // money must fail CLOSED, or the customer pays for a token with no balance.
  if (set === null) throw new Error("Credits unavailable: ledger write failed — payment not settled, retry shortly");
  // Refresh the TTL on the (new) balance key.
  await kvSet(keyFor(token), String(set), BALANCE_TTL);

  // Book the sale. Recovery re-issues a balance that was already bought and
  // already counted, so it passes sale=false — otherwise a customer who loses a
  // token would show up as having bought the same pack twice.
  if (sale) {
    await Promise.all([
      kvIncrBy(LEDGER.packs, 1),
      kvIncrBy(LEDGER.paidCents, Math.round(paidUsd * 100)),
      kvIncrBy(LEDGER.mintedCents, credits),
    ]).catch(() => {
      /* the balance is the money; this is only the books */
    });
  }

  return purchaseReceipt(token, set, credits, paidUsd);
}

/** What a buyer is told about a fresh token. */
function purchaseReceipt(token: string, balanceCents: number, credits: number, paidUsd: number) {
  return {
    creditToken: token,
    balanceUsd: +(balanceCents / 100).toFixed(2),
    paidUsd,
    creditedUsd: +(credits / 100).toFixed(2),
    bonusUsd: +((credits - paidUsd * 100) / 100).toFixed(2),
    howToSpend:
      "Send this token as the `x-credit-token` header on any paid service call. Each call debits its price from your balance — no x402 settlement, no per-call signature. The response returns your remaining balance in `x-credit-balance` (cents).",
    security:
      "This token is a bearer key — anyone holding it can spend the balance. Store it secretly; it is shown only once. If you lose it, the balance can be moved to a fresh token by signing a message from the wallet that paid for it (POST /api/credits/recover) — the lost token stops working at that point. The token itself is never recoverable, because only its hash is stored.",
    expiresInDays: 180,
    checkBalance:
      "GET /api/credits/balance with the same `x-credit-token` header — reads the balance without spending any of it.",
    refundPolicy:
      "Agent paused? Unused paid principal (paidUsd minus spent credit; promotional bonus is non-cash) can be refunded back to the original paying wallet via GET/POST /api/credits/refund.",
    note: "Prepaid credits. Buying again mints a SEPARATE token with its own balance — it does not top up this one; recovery from the paying wallet merges them into one.",
  };
}

const ownerKey = (addr: string) => `credit:owner:${addr.toLowerCase()}`;

/**
 * Remember which wallet paid for a token, so the balance can be recovered if the
 * one-time token is lost.
 *
 * Only the token's HASH is indexed — the plaintext is still never stored. That
 * means recovery cannot return the original token; it re-issues a new one and
 * moves the balance, which is the same thing a customer wants and is strictly
 * safer (a lost-but-leaked token stops working the moment the owner recovers).
 */
export async function linkCreditOwner(owner: string, token: string): Promise<void> {
  if (!kvConfigured() || !/^0x[0-9a-fA-F]{40}$/.test(owner)) return;
  await kvSAdd(ownerKey(owner), keyFor(token));
  // Match the balance TTL so the index can't outlive what it points at.
  await kvExpire(ownerKey(owner), BALANCE_TTL);
}

export interface RecoverResult {
  recoveredCents: number;
  tokensMerged: number;
  minted?: Awaited<ReturnType<typeof mintCredits>>;
}

/**
 * Move every balance this wallet owns onto one new key, in ONE script.
 *
 * It used to be a read, a decrement, a mint and a compensating write per key. Two
 * recoveries of the same wallet could interleave there and leave the balance on
 * both the old and the new token, and a lost reply could lose it. Redis runs a
 * script whole, so the money is now on the old keys or on the new one, never both.
 *
 * KEYS: [1] owner index, [2] new balance, [3] new purchase record, then pairs of
 *       (old balance, old purchase record).
 * ARGV: [1] TTL, [2] new record JSON without its closing brace, then per pair
 *       (paid cents, minted cents) from a verified record, or (0, 0).
 * Returns {cents moved, tokens merged}.
 */
export const RECOVER_LUA = `
local total, merged, principal = 0, 0, 0
local n = (#KEYS - 3) / 2
for i = 1, n do
  local bal = tonumber(redis.call('GET', KEYS[2 + i * 2]) or '0') or 0
  if bal > 0 then
    total = total + bal
    merged = merged + 1
    local paid, minted = tonumber(ARGV[1 + i * 2]), tonumber(ARGV[2 + i * 2])
    if paid > 0 then
      local left = paid - math.max(0, minted - bal)
      if left > 0 then principal = principal + math.min(bal, left) end
    end
    redis.call('DEL', KEYS[2 + i * 2], KEYS[3 + i * 2])
  end
  redis.call('SREM', KEYS[1], KEYS[2 + i * 2])
end
if total <= 0 then return {0, 0} end
redis.call('SET', KEYS[2], string.format('%d', total), 'EX', ARGV[1])
redis.call('SADD', KEYS[1], KEYS[2])
redis.call('EXPIRE', KEYS[1], ARGV[1])
if principal > 0 then
  redis.call('SET', KEYS[3], ARGV[2] .. string.format(',"paidCents":%d,"mintedCents":%d}', principal, total), 'EX', ARGV[1])
end
return {total, merged}
`;

/**
 * Re-issue a single fresh token carrying every remaining cent this wallet has
 * bought, and invalidate the old ones.
 *
 * Callers MUST have verified that the requester controls `owner` (a signature)
 * before calling — this function does not authenticate.
 *
 * Throws when storage did not answer. A retry is always safe: the new key joins
 * the owner index in the same step, so even a balance that moved with its reply
 * lost is found again by the next recovery.
 */
export async function recoverCredits(owner: string): Promise<RecoverResult> {
  if (!kvConfigured()) throw new Error("Credits unavailable: durable storage not configured");
  const unavailable = () => new Error("Credits unavailable: storage did not answer. No balance was lost; sign again to retry.");

  // Through EVAL so a failed read (null) cannot pass for an empty index.
  const keys = await kvEval<string[]>("return redis.call('SMEMBERS', KEYS[1])", [ownerKey(owner)], []);
  if (keys === null) throw unavailable();
  if (!keys.length) return { recoveredCents: 0, tokensMerged: 0 };

  const metas = await kvEval<string[]>(
    "local out = {} for i = 1, #KEYS do out[i] = redis.call('GET', KEYS[i]) or '' end return out",
    keys.map((k) => `${k}:meta`),
    [],
  );
  if (metas === null) throw unavailable();

  // Only verified purchases stay cash-refundable. Credit without a record (bought
  // before refunds existed) is carried over as spendable credit, not as principal.
  const verified = metas.map((raw) => {
    try {
      const m = JSON.parse(raw || "null") as { verified?: boolean; paidCents?: number; mintedCents?: number; network?: string; asset?: string } | null;
      if (m?.verified === true && typeof m.paidCents === "number" && typeof m.mintedCents === "number" && typeof m.network === "string") {
        return { paid: Math.max(0, Math.floor(m.paidCents)), minted: Math.max(0, Math.floor(m.mintedCents)), network: m.network, asset: m.asset };
      }
    } catch {
      /* unreadable record: spendable, not refundable */
    }
    return null;
  });
  const known = verified.filter((m) => m !== null);
  const networks = new Set(known.map((m) => m.network));
  const network = networks.size === 1 ? [...networks][0] : "eip155:8453";
  const asset = network === "eip155:1" && known.every((m) => m.asset === "USDT") ? "USDT" : "USDC";
  const refundable = /^0x[0-9a-fA-F]{40}$/.test(owner);
  const record = JSON.stringify({ payer: owner.toLowerCase(), network, asset, verified: true, updatedAt: new Date().toISOString() }).slice(0, -1);

  const token = `ck_${randomBytes(18).toString("hex")}`;
  const newKey = keyFor(token);
  const moved = await kvEval<number[]>(
    RECOVER_LUA,
    [ownerKey(owner), newKey, `${newKey}:meta`, ...keys.flatMap((k) => [k, `${k}:meta`])],
    [BALANCE_TTL, record, ...verified.flatMap((m) => (m && refundable ? [m.paid, m.minted] : [0, 0]))],
  );
  let total = Number(moved?.[0] ?? 0);
  let merged = Number(moved?.[1] ?? 0);
  if (moved === null) {
    // No reply is not "did not run". The new key is ours alone, so it tells.
    const landed = await kvEval<string>("return redis.call('GET', KEYS[1]) or '0'", [newKey], []);
    if (landed === null || !(Number(landed) > 0)) throw unavailable();
    total = Number(landed);
    merged = keys.length;
  }
  if (total <= 0) return { recoveredCents: 0, tokensMerged: 0 };
  // Not a sale: this balance was bought and booked once already.
  return { recoveredCents: total, tokensMerged: merged, minted: purchaseReceipt(token, total, total, total / 100) };
}

export interface DebitResult {
  ok: boolean;
  /** Remaining balance in cents after a successful debit. */
  remaining: number;
  reason?: "no_kv" | "bad_token" | "insufficient";
  balance?: number; // current balance in cents (on failure, for the 402 hint)
}

/**
 * Atomically debit `priceCents` from a credit token's balance. Returns ok=false
 * (with the current balance) when the token is unknown or underfunded, having
 * refunded any speculative decrement so the balance is never left corrupted.
 */
export async function debitCredit(token: string, priceCents: number): Promise<DebitResult> {
  if (!kvConfigured()) return { ok: false, remaining: 0, reason: "no_kv" };
  const t = (token || "").trim();
  if (!/^ck_[0-9a-f]{36}$/.test(t)) return { ok: false, remaining: 0, reason: "bad_token" };
  const key = keyFor(t);

  const after = await kvDecrBy(key, priceCents);
  if (after === null) return { ok: false, remaining: 0, reason: "no_kv" };
  if (after < 0) {
    // Overdraw (or unknown token, which DECRBY treats as 0) → put it back. When
    // the restored balance is exactly 0 the key was almost certainly minted by
    // this very probe (unknown token) — delete it so bad-token spam can't grow
    // KV with permanent zero-value keys. (A rare 3-way concurrent-overdraw race can
    // resurrect a tiny key via a refund landing after this delete; left as-is
    // deliberately — it's customer-favorable, ≤ one call's price, and any atomic
    // fix would risk the far worse inverse: zeroing a legitimately-restored balance.)
    await kvIncrBy(key, priceCents);
    const balance = after + priceCents;
    if (balance === 0) await kvDel(key);
    return { ok: false, remaining: 0, reason: "insufficient", balance: Math.max(0, balance) };
  }
  await Promise.all([kvIncrBy(LEDGER.spentCents, priceCents), kvIncrBy(LEDGER.spentCalls, 1)]).catch(() => {
    /* the debit above is the money; this is only the books */
  });
  return { ok: true, remaining: after };
}

/**
 * Return `cents` to a token's balance — used to undo a debit when the handler
 * fails AFTER we've already charged (debit-first ordering avoids the double-spend
 * race, so the refund is the compensating action on the error path).
 */
export async function refundCredit(token: string, cents: number): Promise<void> {
  const t = (token || "").trim();
  if (!kvConfigured() || !/^ck_[0-9a-f]{36}$/.test(t)) return;

  // Both ways of getting this wrong cost someone real money, in opposite
  // directions. Dropping the refund leaves a customer paying for a call that
  // failed. Applying it twice pays them for it. The old code retried a bare
  // INCRBY, which chose the second: a null answer is not a null write — a
  // timeout can lose the reply to a command that already executed.
  //
  // One guard key per refund makes the retry safe. Retrying with the SAME guard
  // either applies the increment (if the first attempt truly never ran) or comes
  // back ALREADY (if it did), and never both.
  const guard = `refund:${crypto.randomUUID()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await kvIncrByOnce(keyFor(t), cents, guard);
    if (r !== null) {
      // Unwind the books too: a refunded call was delivered but not billed, so
      // counting it as drawn-down credit would overstate what we have earned and
      // understate what we still owe.
      await Promise.all([kvIncrBy(LEDGER.spentCents, -cents), kvIncrBy(LEDGER.spentCalls, -1)]).catch(() => {});
      return; // applied now, or proven already applied
    }
    await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
  }

  // KV stayed unreachable. The customer has been charged for a call they did not
  // get, and this is the last moment we know it — so write it where a person can
  // find it rather than letting it end here. Best-effort by definition: if this
  // fails too, KV is down and there is nowhere left to put it.
  try {
    await kvLPush("credits:refunds:stuck", JSON.stringify({ token: keyFor(t), cents, at: new Date().toISOString() }), 500);
  } catch {
    /* nothing left to try */
  }
}

/**
 * Refunds we owed and could not pay because KV was unreachable at the moment
 * the call failed. Written by `refundCredit` as a last act; read here so the
 * money has somewhere to be seen rather than ending in a log line nobody opens.
 */
export async function stuckRefunds(): Promise<{ count: number; cents: number; items: unknown[] }> {
  if (!kvConfigured()) return { count: 0, cents: 0, items: [] };
  const raw = await kvLRange("credits:refunds:stuck", 0, 49);
  const items = raw
    .map((r) => {
      try {
        return JSON.parse(r) as { cents?: number };
      } catch {
        return null;
      }
    })
    .filter(Boolean) as Array<{ cents?: number }>;
  return { count: items.length, cents: items.reduce((n, i) => n + (i.cents ?? 0), 0), items };
}

/** Read-only balance for a token (cents). 0 when unknown/expired/no-KV. */
export async function creditBalance(token: string): Promise<number> {
  const t = (token || "").trim();
  if (!kvConfigured() || !/^ck_[0-9a-f]{36}$/.test(t)) return 0;
  const cents = await kvGetNumber(keyFor(t));
  return cents > 0 ? cents - Math.ceil((await fracOf(t)) / 10) : cents;
}

/**
 * Balance plus how long it has left — what a prepaid customer needs to see
 * without spending a call to find out. The balance TTL is the expiry, so it is
 * read straight off the key rather than tracked separately.
 */
export async function creditStatus(token: string): Promise<{ cents: number; expiresInDays: number | null }> {
  const t = (token || "").trim();
  if (!kvConfigured() || !/^ck_[0-9a-f]{36}$/.test(t)) return { cents: 0, expiresInDays: null };
  const key = keyFor(t);
  // What can still be spent: the owed sub-cent remainder is already used.
  const cents = (await kvGetNumber(key)) - Math.ceil((await fracOf(t)) / 10);
  if (cents <= 0) return { cents: 0, expiresInDays: null };
  const res = await kvPipeline([["ttl", key]]);
  const ttl = Number((res?.[0] as { result?: unknown } | undefined)?.result ?? res?.[0] ?? -1);
  return { cents, expiresInDays: Number.isFinite(ttl) && ttl > 0 ? Math.ceil(ttl / 86400) : null };
}


// ─── Sub-cent metering ──────────────────────────────────────────────────────
//
// The balance is whole cents and stays that way: every existing reader, the 402
// hint and the books keep working. A service priced below a cent (or at a
// fraction of one) adds its price in mills to a per-token remainder; whole cents
// leave the balance only as the remainder reaches ten. Five $0.002 calls cost
// one cent, not five. Both scripts run inside Redis, so a debit and its
// remainder can never be applied halfway, and the refund is guarded so a retry
// can never apply it twice.

const fracKeyFor = (token: string) => `${keyFor(token)}:mills`;

/** KEYS: balance, remainder. ARGV: mills. → [cents taken | -1 insufficient | -2 unknown, balance cents, remainder mills] */
export const DEBIT_MILLS_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {-2, 0, 0} end
local bal = tonumber(raw)
local frac = tonumber(redis.call('GET', KEYS[2]) or '0')
local owed = frac + tonumber(ARGV[1])
if bal * 10 < owed then return {-1, bal, frac} end
local cents = math.floor(owed / 10)
local rest = owed - cents * 10
if cents > 0 then bal = redis.call('DECRBY', KEYS[1], cents) end
local pttl = redis.call('PTTL', KEYS[1])
if rest > 0 then
  if pttl > 0 then redis.call('SET', KEYS[2], rest, 'PX', pttl) else redis.call('SET', KEYS[2], rest) end
else
  redis.call('DEL', KEYS[2])
end
return {cents, bal, rest}
`;

/** KEYS: balance, remainder, guard. ARGV: mills. → [cents returned] or [-9] when already applied. */
export const REFUND_MILLS_LUA = `
if not redis.call('SET', KEYS[3], '1', 'NX', 'EX', 86400) then return {-9} end
if redis.call('EXISTS', KEYS[1]) == 0 then return {0} end
local frac = tonumber(redis.call('GET', KEYS[2]) or '0') - tonumber(ARGV[1])
local cents = 0
while frac < 0 do
  frac = frac + 10
  cents = cents + 1
end
if cents > 0 then redis.call('INCRBY', KEYS[1], cents) end
local pttl = redis.call('PTTL', KEYS[1])
if frac > 0 then
  if pttl > 0 then redis.call('SET', KEYS[2], frac, 'PX', pttl) else redis.call('SET', KEYS[2], frac) end
else
  redis.call('DEL', KEYS[2])
end
return {cents}
`;

export interface MillsDebit {
  ok: boolean;
  /** Spendable balance after the debit, in mills (cents × 10 minus the owed remainder). */
  remainingMills: number;
  reason?: "no_kv" | "bad_token" | "insufficient";
  balanceMills?: number;
}

/**
 * Debit a price given in mills. Every price goes through the one script, whole
 * cents included: a whole-cent DECRBY ignored an owed remainder, so a balance
 * that covered the price but not the remainder went negative. One EVAL is also
 * one command, where DECRBY plus reading the remainder was two.
 */
export async function debitCreditMills(token: string, mills: number): Promise<MillsDebit> {
  if (!kvConfigured()) return { ok: false, remainingMills: 0, reason: "no_kv" };
  const t = (token || "").trim();
  if (!/^ck_[0-9a-f]{36}$/.test(t)) return { ok: false, remainingMills: 0, reason: "bad_token" };
  const r = await kvEval<number[]>(DEBIT_MILLS_LUA, [keyFor(t), fracKeyFor(t)], [mills]);
  if (!Array.isArray(r)) return { ok: false, remainingMills: 0, reason: "no_kv" };
  const [cents, bal, rest] = r.map(Number);
  if (cents === -2) return { ok: false, remainingMills: 0, reason: "bad_token", balanceMills: 0 };
  if (cents < 0) return { ok: false, remainingMills: 0, reason: "insufficient", balanceMills: Math.max(0, bal * 10 - rest) };
  await Promise.all([kvIncrBy(LEDGER.spentCents, cents), kvIncrBy(LEDGER.spentCalls, 1)]).catch(() => {
    /* the debit above is the money; this is only the books */
  });
  return { ok: true, remainingMills: bal * 10 - rest };
}

/** Undo a debitCreditMills exactly, at most once per call however often it is retried. */
export async function refundCreditMills(token: string, mills: number): Promise<void> {
  const t = (token || "").trim();
  if (!kvConfigured() || !/^ck_[0-9a-f]{36}$/.test(t)) return;
  const guard = `refund:${crypto.randomUUID()}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await kvEval<number[]>(REFUND_MILLS_LUA, [keyFor(t), fracKeyFor(t), guard], [mills]).catch(() => null);
    if (Array.isArray(r)) {
      const cents = Number(r[0]);
      if (cents >= 0) await Promise.all([kvIncrBy(LEDGER.spentCents, -cents), kvIncrBy(LEDGER.spentCalls, -1)]).catch(() => {});
      return; // applied now (cents ≥ 0) or proven already applied (-9)
    }
    await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
  }
  console.error(`[credits] refund of ${mills} mills could not be confirmed for ${keyFor(t)}`);
  // Same place refundCredit writes it, so an owed refund has somewhere to be seen.
  try {
    await kvLPush("credits:refunds:stuck", JSON.stringify({ token: keyFor(t), cents: mills / 10, mills, at: new Date().toISOString() }), 500);
  } catch {
    /* nothing left to try */
  }
}

async function fracOf(token: string): Promise<number> {
  const t = (token || "").trim();
  if (!kvConfigured() || !/^ck_[0-9a-f]{36}$/.test(t)) return 0;
  return (await kvGetNumber(fracKeyFor(t)).catch(() => 0)) || 0;
}


// ─── Fleet: child tokens that draw from a parent's balance ──────────────────
//
// A child token holds no money. It is a spending policy (status, daily cap,
// per-call max, service allowlist) pointing at a parent balance, so issuing one
// mints nothing and the liability ledger is untouched: when a child spends, the
// PARENT's balance falls and `credits:spent` rises exactly as if the parent had
// made the call. Management lives in src/lib/fleet.ts; the two functions that
// move money live here, beside the balance keys they move.
//
// The policy check and the debit are one script. Checking first and debiting
// second would let a call that read "active" just before a pause still spend
// after it, and let N concurrent calls each see headroom under the cap and all
// spend. Inside one EVAL the record, the day's spend counter and the parent's
// balance are read and written together, on the primary — a pause written a
// moment ago is what the very next call sees, never a replica's older copy.
//
// The money part of both scripts is DEBIT_MILLS_LUA / REFUND_MILLS_LUA verbatim,
// wrapped in a local function, so a child spends and is refunded by exactly
// the arithmetic a parent is.

/**
 * KEYS: parent balance, parent remainder, child record, child day-spend, child hour-spend.
 * ARGV: mills, parent handle, service id, day-spend TTL seconds, hour-spend TTL seconds.
 * → [code, parent balance cents, parent remainder mills, spent today mills, cap mills,
 *    spent this hour mills, hourly cap mills (0 = none)]
 * code ≥ 0: cents taken (as DEBIT_MILLS_LUA). -1 parent underfunded, -2 parent
 * balance gone, -3 daily cap, -4 over per-call max, -5 not on allowlist,
 * -6 paused, -7 no such child (deleted, expired, or not this parent's),
 * -8 hourly cap.
 *
 * The hour counter is kept even when no hourly cap is set, so an owner who
 * adds one mid-hour is enforcing against what was really spent.
 */
export const CHILD_DEBIT_LUA = `
local rec = redis.call('HMGET', KEYS[3], 'parent', 'status', 'allow', 'max', 'cap', 'hcap')
if (not rec[1]) or rec[1] ~= ARGV[2] then return {-7, 0, 0, 0, 0, 0, 0} end
local cap = tonumber(rec[5] or '0') or 0
local hcap = tonumber(rec[6] or '0') or 0
local spent = tonumber(redis.call('GET', KEYS[4]) or '0') or 0
local hspent = tonumber(redis.call('GET', KEYS[5]) or '0') or 0
if rec[2] ~= 'active' then return {-6, 0, 0, spent, cap, hspent, hcap} end
local allow = rec[3] or ''
if allow ~= '' and not string.find(allow, ',' .. ARGV[3] .. ',', 1, true) then return {-5, 0, 0, spent, cap, hspent, hcap} end
local mills = tonumber(ARGV[1])
local max = tonumber(rec[4] or '0') or 0
if max > 0 and mills > max then return {-4, 0, 0, spent, cap, hspent, hcap} end
if spent + mills > cap then return {-3, 0, 0, spent, cap, hspent, hcap} end
if hcap > 0 and hspent + mills > hcap then return {-8, 0, 0, spent, cap, hspent, hcap} end
local function debit()
${DEBIT_MILLS_LUA}
end
local r = debit()
if r[1] >= 0 then
  spent = redis.call('INCRBY', KEYS[4], mills)
  redis.call('EXPIRE', KEYS[4], tonumber(ARGV[4]))
  hspent = redis.call('INCRBY', KEYS[5], mills)
  redis.call('EXPIRE', KEYS[5], tonumber(ARGV[5]))
end
return {r[1], r[2], r[3], spent, cap, hspent, hcap}
`;

/**
 * KEYS: parent balance, parent remainder, guard, child day-spend, then
 * optionally the child hour-spend. ARGV: mills.
 * → as REFUND_MILLS_LUA. The parent's money and the child's cap counters are
 * restored together and under the same once-guard, so a retried refund can
 * neither pay twice nor un-count a cap twice.
 */
export const CHILD_REFUND_LUA = `
local function refund()
${REFUND_MILLS_LUA}
end
local r = refund()
if r[1] ~= -9 then
  for i = 4, #KEYS do
    local s = tonumber(redis.call('GET', KEYS[i]) or '0') or 0
    local back = math.min(s, tonumber(ARGV[1]))
    if back > 0 then redis.call('DECRBY', KEYS[i], back) end
  end
end
return r
`;

export type ChildRefusal = "paused" | "not_allowed" | "over_call_max" | "daily_cap" | "hourly_cap" | "revoked" | "parent_empty" | "parent_gone";

export interface ChildDebit {
  ok: boolean;
  /** What this child can still spend right now: the lowest of the parent's balance, today's cap headroom and this hour's. */
  remainingMills: number;
  spentTodayMills: number;
  capMills: number;
  spentThisHourMills: number;
  /** 0 when the child has no hourly cap. */
  hourlyCapMills: number;
  reason?: "no_kv" | ChildRefusal;
}

const CHILD_CODES: Record<number, ChildRefusal> = {
  [-1]: "parent_empty",
  [-2]: "parent_gone",
  [-3]: "daily_cap",
  [-4]: "over_call_max",
  [-5]: "not_allowed",
  [-6]: "paused",
  [-7]: "revoked",
  [-8]: "hourly_cap",
};

const HANDLE = /^[0-9a-f]{24}$/;

/**
 * Charge a child call to its parent's balance, after enforcing the child's
 * policy in the same atomic step. `recordKey` and `spendKey` come from
 * src/lib/fleet.ts; the parent is named by its handle and its balance key is
 * built here, so no other module ever spells a `credit:` key.
 */
export async function debitChildMills(a: {
  parentHandle: string;
  recordKey: string;
  spendKey: string;
  hourSpendKey: string;
  serviceId: string;
  mills: number;
  spendTtlSeconds: number;
  hourSpendTtlSeconds: number;
}): Promise<ChildDebit> {
  const none = { ok: false, remainingMills: 0, spentTodayMills: 0, capMills: 0, spentThisHourMills: 0, hourlyCapMills: 0, reason: "no_kv" as const };
  if (!kvConfigured() || !HANDLE.test(a.parentHandle)) return none;
  const bal = `credit:${a.parentHandle}`;
  const r = await kvEval<number[]>(
    CHILD_DEBIT_LUA,
    [bal, `${bal}:mills`, a.recordKey, a.spendKey, a.hourSpendKey],
    [a.mills, a.parentHandle, a.serviceId, a.spendTtlSeconds, a.hourSpendTtlSeconds],
  );
  if (!Array.isArray(r)) return none;
  const [code, cents, rest, spent, cap, hspent = 0, hcap = 0] = r.map(Number);
  if (code < 0) {
    return { ok: false, remainingMills: 0, spentTodayMills: spent, capMills: cap, spentThisHourMills: hspent, hourlyCapMills: hcap, reason: CHILD_CODES[code] ?? "revoked" };
  }
  await Promise.all([kvIncrBy(LEDGER.spentCents, code), kvIncrBy(LEDGER.spentCalls, 1)]).catch(() => {
    /* the debit above is the money; this is only the books */
  });
  const headroom = Math.min(cents * 10 - rest, cap - spent, hcap > 0 ? hcap - hspent : Infinity);
  return {
    ok: true,
    remainingMills: Math.max(0, headroom),
    spentTodayMills: spent,
    capMills: cap,
    spentThisHourMills: hspent,
    hourlyCapMills: hcap,
  };
}

/** Undo a debitChildMills exactly once: money back to the parent, the spend back off the child's day and hour. */
export async function refundChildMills(a: { parentHandle: string; spendKey: string; hourSpendKey?: string; mills: number }): Promise<void> {
  if (!kvConfigured() || !HANDLE.test(a.parentHandle)) return;
  const bal = `credit:${a.parentHandle}`;
  const guard = `refund:${crypto.randomUUID()}`;
  const keys = [bal, `${bal}:mills`, guard, a.spendKey, ...(a.hourSpendKey ? [a.hourSpendKey] : [])];
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await kvEval<number[]>(CHILD_REFUND_LUA, keys, [a.mills]).catch(() => null);
    if (Array.isArray(r)) {
      const cents = Number(r[0]);
      if (cents >= 0) await Promise.all([kvIncrBy(LEDGER.spentCents, -cents), kvIncrBy(LEDGER.spentCalls, -1)]).catch(() => {});
      return; // applied now (cents ≥ 0) or proven already applied (-9)
    }
    await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
  }
  console.error(`[credits] child refund of ${a.mills} mills could not be confirmed for ${bal}`);
  try {
    await kvLPush("credits:refunds:stuck", JSON.stringify({ token: bal, cents: a.mills / 10, mills: a.mills, child: a.spendKey, childHour: a.hourSpendKey ?? null, at: new Date().toISOString() }), 500);
  } catch {
    /* nothing left to try */
  }
}

/**
 * Is this a live parent balance — a token we minted whose balance key still
 * exists? Asked with EVAL so the primary answers: a token minted a second ago
 * must not look unknown because a replica has not caught up. Child tokens have
 * no balance key of their own, so they always answer false.
 */
export async function isLiveCreditBalance(token: string): Promise<boolean> {
  const t = (token || "").trim();
  if (!kvConfigured() || !isCreditTokenShape(t)) return false;
  const r = await kvEval<number>("return redis.call('EXISTS', KEYS[1])", [keyFor(t)], []);
  return Number(r) === 1;
}
