import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Credit recovery moves real balance between keys, so the invariant that matters
 * is conservation. These tests run the real scripts (fengari): whatever leaves the
 * old tokens lands on exactly one new one, whoever else is recovering or spending.
 */
const h = vi.hoisted(() => ({ redis: null as any, failNext: 0, loseReply: "" as string }));
vi.mock("@/lib/kv", async () => {
  const { LuaRedis, kvBackedBy } = await import("./helpers/lua-redis");
  h.redis = new LuaRedis();
  const kv = kvBackedBy(h.redis);
  return {
    ...kv,
    kvEval: async (script: string, keys: string[], args: (string | number)[]) => {
      await Promise.resolve(); // let concurrent callers interleave between scripts
      if (h.failNext > 0 && h.failNext-- === 1) return null;
      const r = await kv.kvEval(script, keys, args);
      return h.loseReply && script.includes(h.loseReply) ? null : r;
    },
  };
});

import { recoverCredits, linkCreditOwner, mintCredits, debitCredit, creditHandle } from "@/lib/credits";

const OWNER = "0x973a31858f4d2125f48c880542da11a2796f12d6";
const keyOf = (t: string) => `credit:${creditHandle(t)}`;
const balance = (t: string) => h.redis.getNum(keyOf(t)) as number;
const metaOf = (t: string) => JSON.parse(h.redis.command(["GET", `${keyOf(t)}:meta`]) ?? "null");
/** Every cent spendable by anyone. */
const allCredit = () => (h.redis.keys("credit:") as string[]).filter((k) => /^credit:[0-9a-f]{24}$/.test(k)).reduce((n, k) => n + h.redis.getNum(k), 0);

async function pack(cents: number, meta?: Record<string, unknown>) {
  const { creditToken } = await mintCredits(cents, cents / 100, false);
  await linkCreditOwner(OWNER, creditToken);
  if (meta) h.redis.command(["SET", `${keyOf(creditToken)}:meta`, JSON.stringify({ payer: OWNER, network: "eip155:8453", asset: "USDC", verified: true, ...meta })]);
  return creditToken;
}

beforeEach(() => {
  h.redis.reset();
  h.failNext = 0;
  h.loseReply = "";
});

describe("recoverCredits", () => {
  it("merges every balance onto one fresh token and kills the old ones", async () => {
    const [a, b] = [await pack(100), await pack(25)];
    const r = await recoverCredits(OWNER);
    expect(r).toMatchObject({ recoveredCents: 125, tokensMerged: 2 });
    expect(r.minted!.creditToken).toMatch(/^ck_[0-9a-f]{36}$/);
    expect(r.minted!.balanceUsd).toBe(1.25);
    expect([balance(a), balance(b), balance(r.minted!.creditToken)]).toEqual([0, 0, 125]);
    expect((await debitCredit(a, 5)).ok).toBe(false);
    expect((await debitCredit(r.minted!.creditToken, 5)).remaining).toBe(120);
  });

  it("concurrent recoveries never double the balance", async () => {
    await pack(100);
    await pack(40);
    const all = await Promise.allSettled([recoverCredits(OWNER), recoverCredits(OWNER), recoverCredits(OWNER)]);
    expect(all.every((x) => x.status === "fulfilled")).toBe(true);
    expect(allCredit()).toBe(140);
    const last = await recoverCredits(OWNER);
    expect(last.recoveredCents).toBe(140);
    expect(allCredit()).toBe(140);
  });

  it("does not re-issue cents a concurrent call spends", async () => {
    const t = await pack(100);
    const [rec, spend] = await Promise.all([recoverCredits(OWNER), debitCredit(t, 30)]);
    expect(rec.recoveredCents + (spend.ok ? 30 : 0)).toBe(100);
  });

  it("returns the new token when the move ran but its reply was lost", async () => {
    await pack(250);
    h.loseReply = "local total, merged, principal";
    const r = await recoverCredits(OWNER);
    expect(r.recoveredCents).toBe(250);
    expect(balance(r.minted!.creditToken)).toBe(250);
  });

  it("changes nothing when storage does not answer, and a retry succeeds", async () => {
    const t = await pack(80);
    for (const step of [1, 2, 3]) {
      h.failNext = step;
      await recoverCredits(OWNER).then(
        () => expect.unreachable("must report the outage"),
        (e) => expect(e.message).toMatch(/retry/i),
      );
      expect(balance(t)).toBe(80);
    }
    expect((await recoverCredits(OWNER)).recoveredCents).toBe(80);
  });

  it("reports nothing to recover for an empty or unknown wallet, and stops tracking spent tokens", async () => {
    expect((await recoverCredits(OWNER)).recoveredCents).toBe(0);
    const t = await pack(10);
    await debitCredit(t, 10);
    const r = await recoverCredits(OWNER);
    expect(r).toEqual({ recoveredCents: 0, tokensMerged: 0 });
    expect(h.redis.command(["SMEMBERS", `credit:owner:${OWNER}`])).toEqual([]);
  });

  it("keeps verified principal refundable even when another token has no record", async () => {
    await pack(100); // bought before purchase records existed
    const big = await pack(14_000, { paidCents: 10_000, mintedCents: 14_000 });
    await debitCredit(big, 1_000);
    const r = await recoverCredits(OWNER);
    // $100 paid, $10 of credit spent: $90 principal, never the whole balance.
    expect(metaOf(r.minted!.creditToken)).toMatchObject({ paidCents: 9_000, mintedCents: 13_100, payer: OWNER, verified: true });
  });

  it("writes no refund record when nothing was verified", async () => {
    await pack(100);
    await pack(50, { paidCents: 50, mintedCents: 50, verified: false });
    const r = await recoverCredits(OWNER);
    expect(metaOf(r.minted!.creditToken)).toBeNull();
  });
});

describe("linkCreditOwner", () => {
  it("indexes the token hash, never the token itself, under the lowercased owner", async () => {
    const token = `ck_${"b".repeat(36)}`;
    await linkCreditOwner(OWNER.toUpperCase().replace("0X", "0x"), token);
    expect(h.redis.command(["SMEMBERS", `credit:owner:${OWNER}`])).toEqual([keyOf(token)]);
    expect(keyOf(token)).not.toContain(token);
  });

  it("ignores anything that isn't an address", async () => {
    await linkCreditOwner("not-an-address", `ck_${"d".repeat(36)}`);
    expect(h.redis.keys()).toEqual([]);
  });
});

/**
 * The message is built in two places — the route and the client component — and
 * a signature over a mismatched string verifies as "not yours". That failure is
 * silent and only shows up when a real customer tries to recover, so pin the
 * exact bytes here and round-trip a real signature through viem.
 *
 * These two import the route module and viem at call time, which the runner has
 * to transform first — seconds, not milliseconds, when the whole suite is warming
 * up at once. The default 5s timeout fails them for that alone, so it is raised
 * here: what is being asserted is string equality, not speed.
 */
describe("recovery message + signature round-trip", () => {
  it("produces the exact string both sides must agree on", { timeout: 30_000 }, async () => {
    const { recoveryMessage } = await import("@/lib/credits-recovery");
    expect(recoveryMessage("0xABCdef0000000000000000000000000000000001", "2026-07-29T00:00:00.000Z")).toBe(
      [
        "x402 Bazaar — recover credit balance",
        "",
        "Address: 0xabcdef0000000000000000000000000000000001",
        "Issued: 2026-07-29T00:00:00.000Z",
        "",
        "Signing this re-issues your credit token and moves the remaining balance to it.",
        "Any token issued earlier stops working.",
      ].join("\n"),
    );
  });

  it("verifies a signature produced by the paying wallet, and rejects another wallet's", { timeout: 30_000 }, async () => {
    const { recoveryMessage } = await import("@/lib/credits-recovery");
    const { privateKeyToAccount } = await import("viem/accounts");
    const { verifyMessage } = await import("viem");

    const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const stranger = privateKeyToAccount(`0x${"22".repeat(32)}`);
    const issuedAt = new Date().toISOString();
    const message = recoveryMessage(owner.address, issuedAt);
    const signature = await owner.signMessage({ message });

    expect(await verifyMessage({ address: owner.address, message, signature })).toBe(true);
    expect(await verifyMessage({ address: stranger.address, message, signature })).toBe(false);
    // A signature over a different timestamp must not authorise this request.
    const otherMessage = recoveryMessage(owner.address, "2020-01-01T00:00:00.000Z");
    expect(await verifyMessage({ address: owner.address, message: otherMessage, signature })).toBe(false);
  });
});
