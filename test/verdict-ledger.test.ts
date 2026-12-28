import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import {
  chainForService,
  collapsed,
  firstPerToken,
  isVerdictService,
  summarize,
  verdictFromBody,
  __test,
  type Outcome,
  type VerdictEntry,
} from "@/lib/verdict-ledger";

const e = (over: Partial<VerdictEntry>): VerdictEntry => ({
  id: "a",
  at: "2026-12-25T10:00:00Z",
  service: "token-verdict",
  chain: "base",
  address: "0x1111111111111111111111111111111111111111",
  verdict: "AVOID",
  t0: { priceUsd: 1, liquidityUsd: 100_000 },
  ...over,
});

describe("verdict ledger", () => {
  it("maps verdict services to DexScreener chains and skips the rest", () => {
    expect(chainForService("token-verdict")).toBe("base");
    expect(chainForService("sol-token-verdict")).toBe("solana");
    expect(chainForService("arb-token-verdict")).toBe("arbitrum");
    expect(chainForService("eth-token-verdict")).toBe("ethereum");
    expect(chainForService("token-risk")).toBeNull();
    expect(isVerdictService("safe-swap")).toBe(false);
  });

  it("reads address or mint and the verdict from a paid body", () => {
    expect(verdictFromBody({ data: { address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", verdict: "CAUTION", confidence: "high" } })).toEqual({
      address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed",
      verdict: "CAUTION",
      confidence: "high",
    });
    expect(verdictFromBody({ data: { mint: "So11111111111111111111111111111111111111112", verdict: "SAFE" } })?.address).toBe(
      "So11111111111111111111111111111111111111112",
    );
    expect(verdictFromBody({ error: "x" })).toBeNull();
  });

  it("counts a collapse on -80% price, -90% liquidity or a vanished pair", () => {
    const t0 = { priceUsd: 1, liquidityUsd: 100_000 };
    expect(collapsed(t0, { priceUsd: 0.19, liquidityUsd: 100_000 })).toBe(true);
    expect(collapsed(t0, { priceUsd: 0.9, liquidityUsd: 9_000 })).toBe(true);
    expect(collapsed(t0, null)).toBe(true);
    expect(collapsed(t0, { priceUsd: 0.5, liquidityUsd: 50_000 })).toBe(false);
  });

  it("keeps only the first verdict per token", () => {
    const rows = firstPerToken([
      e({ id: "late", at: "2026-12-26T00:00:00Z", verdict: "SAFE", address: "0x1111111111111111111111111111111111111111" }),
      e({ id: "early", address: "0x1111111111111111111111111111111111111111".toUpperCase().replace("0X", "0x") }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("early");
  });

  it("summarizes measured outcomes per class and leaves unmeasurable tokens out of the rate", () => {
    const entries = [
      e({ id: "a1", address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1" }),
      e({ id: "a2", address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2" }),
      e({ id: "s1", address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1", verdict: "SAFE" }),
      e({ id: "s2", address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2", verdict: "SAFE", t0: null }),
    ];
    const k = __test.outcomeKey;
    const out = new Map<string, Outcome>([
      [k("a1", 1), { at: "x", snap: null }],
      [k("a2", 1), { at: "x", snap: { priceUsd: 0.9, liquidityUsd: 90_000 } }],
      [k("s1", 1), { at: "x", snap: { priceUsd: 1.1, liquidityUsd: 100_000 } }],
    ]);
    const s = summarize(entries, out, new Date("2026-12-27T00:00:00Z"));
    const avoid = s.classes.find((c) => c.verdict === "AVOID")!;
    const safe = s.classes.find((c) => c.verdict === "SAFE")!;
    expect(s.classes[0].verdict).toBe("AVOID");
    expect(avoid.horizons["1d"]).toMatchObject({ measured: 2, collapsed: 1 });
    expect(safe.tokens).toBe(2);
    expect(safe.unmeasurable).toBe(1);
    expect(safe.horizons["1d"]).toMatchObject({ measured: 1, collapsed: 0 });
    expect(safe.horizons["1d"].medianPriceChangePct).toBeCloseTo(10);
    expect(s.caughtRugs).toHaveLength(1);
    expect(s.caughtRugs?.[0]).toMatchObject({
      id: "a1",
      chain: "base",
      address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1",
      horizon: "1d",
      priceChangePct: -100,
      proofUrl: "/api/accuracy/proof?id=a1",
    });
    expect(s.caughtRugs?.[0].cardUrl).toContain("/brand/verdict?");
  });

  it("surfaces 12h early Base rug collapses and signs t0 verdict proofs with Ed25519", async () => {
    const crypto = await import("node:crypto");
    const prev = process.env.RESPONSE_SIGNING_KEY;
    process.env.RESPONSE_SIGNING_KEY = "11".repeat(32);
    try {
      const { signVerdictProof } = await import("@/lib/response-signature");
      const proof = signVerdictProof({
        chain: "base",
        address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa9",
        verdict: "AVOID",
        at: "2026-12-28T08:00:00.000Z",
        priceUsd: 0.05,
        liquidityUsd: 24000,
      });
      expect(proof).not.toBeNull();
      // Cryptographically verify the Ed25519 signature against the public key
      const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
      const pubKey = crypto.createPublicKey({
        key: Buffer.concat([spkiPrefix, Buffer.from(proof!.pubkey, "base64")]),
        format: "der",
        type: "spki",
      });
      const verified = crypto.verify(
        null,
        Buffer.from(proof!.msgB64, "base64"),
        pubKey,
        Buffer.from(proof!.sig, "base64"),
      );
      expect(verified).toBe(true);

      const entry = e({
        id: "fastRug",
        address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa9",
        source: "scout",
        symbol: "RUGX",
        proof,
      });
      const out = new Map<string, Outcome>([[__test.outcomeKey("fastRug", "12h"), { at: "2026-12-28T20:15:00.000Z", snap: { priceUsd: 0.01, liquidityUsd: 400 } }]]);
      const s = summarize([entry], out, new Date("2026-12-28T20:20:00.000Z"));
      expect(s.scoutTokens).toBe(1);
      expect(s.caughtRugs?.[0]).toMatchObject({
        id: "fastRug",
        symbol: "RUGX",
        source: "scout",
        horizon: "12h",
        ed25519Signed: true,
      });
    } finally {
      if (prev === undefined) delete process.env.RESPONSE_SIGNING_KEY;
      else process.env.RESPONSE_SIGNING_KEY = prev;
    }
  });
});
