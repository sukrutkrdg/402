import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { tagsFor, INDEXED_TAGS, needPhrase } from "../src/lib/tags";
import { SERVICES } from "@/lib/services";

/**
 * Discovery tags used to be `[category, "x402", "base"]` for every listing, so
 * all 60 Onchain services carried the identical three words and nothing we sell
 * could be reached by searching for what it does. The endpoint leading our
 * category on distinct payers lists `honeypot check, honeypot detector, can i
 * sell token, token scam check, rug detection` — we listed `onchain`.
 */
function services(): { id: string; category: string }[] {
  const dir = new URL("../src/lib/catalog/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "types.ts" && f !== "index.ts");
  const out: { id: string; category: string }[] = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    for (const chunk of src.split(/\r?\n {2}\{\r?\n/).slice(1)) {
      const body = chunk.split(/\r?\n {2}\},?\r?\n/)[0];
      const id = body.match(/^\s*id:\s*"([\w-]+)",/m)?.[1];
      const category = body.match(/^\s*category:\s*"([^"]+)"/m)?.[1];
      if (id && category && !/^\s*\/\//.test(body)) out.push({ id, category });
    }
  }
  return out;
}

describe("tags describe what a service does", () => {
  it("gives the token-safety services the words buyers search", () => {
    // The exact vocabulary competitors in this category use.
    for (const [id, word] of [
      ["token-risk", "honeypot"],
      ["token-risk", "rug-check"],
      ["sellability", "can-i-sell"],
      ["contract-danger", "contract-risk"],
      ["pre-trade-gate", "pre-trade"],
      ["sanctions", "ofac"],
      ["sign-guard", "wallet-security"],
    ] as const) {
      expect(tagsFor({ id, category: "Onchain" }), `${id} must be findable by "${word}"`).toContain(word);
    }
  });

  it("no longer gives every service in a category the same tags", () => {
    const all = services();
    expect(all.length).toBeGreaterThan(100);
    const byCategory = new Map<string, Set<string>>();
    for (const s of all) {
      const key = `${s.category}::${tagsFor(s).join(",")}`;
      const set = byCategory.get(s.category) ?? new Set<string>();
      set.add(key);
      byCategory.set(s.category, set);
    }
    // Every category with more than one service must produce more than one tag set.
    for (const [cat, sets] of byCategory) {
      const n = all.filter((s) => s.category === cat).length;
      if (n > 1) expect(sets.size, `${cat}: ${n} services share one tag set`).toBeGreaterThan(1);
    }
  });

  it("always keeps the protocol and chain tags, and stays readable", () => {
    for (const s of services()) {
      const t = tagsFor(s);
      expect(t, `${s.id}`).toContain("x402");
      expect(t, `${s.id}`).toContain("base");
      expect(t.length, `${s.id} has ${t.length} tags`).toBeLessThanOrEqual(14);
      expect(new Set(t).size, `${s.id} has duplicate tags`).toBe(t.length);
      for (const tag of t) expect(tag, `${s.id}: "${tag}"`).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("puts the words that say what a service does in the first five (the index keeps only those)", () => {
    // CDP Bazaar stores only the first INDEXED_TAGS tags. token-price used to index
    // as onchain, evm, wallet-intel, security, data: the same five as every
    // Onchain service without an explicit list.
    const generic = new Set(["onchain", "evm", "wallet-intel", "security", "data", "base", "x402"]);
    for (const s of services()) {
      const first = tagsFor(s).slice(0, INDEXED_TAGS);
      expect(first.some((t) => !generic.has(t)), `${s.id}: ${first.join(",")}`).toBe(true);
    }
    expect(tagsFor({ id: "token-price", category: "Onchain" }).slice(0, INDEXED_TAGS)).toContain("token-price");
    expect(tagsFor({ id: "token-risk", category: "Onchain" }).slice(0, INDEXED_TAGS)).toEqual(expect.arrayContaining(["token-safety", "token-security"]));
    expect(tagsFor({ id: "token-approvals", category: "Onchain" }).slice(0, INDEXED_TAGS)).toContain("approval-check");
    expect(tagsFor({ id: "wallet-drain-watch", category: "Onchain" }).slice(0, INDEXED_TAGS)).toContain("wallet-risk");
  });

  it("falls back to the id for a service nobody listed", () => {
    // A service added later must never end up with only the generic words.
    const t = tagsFor({ id: "morpho-liquidatable", category: "Lending" });
    expect(t).toContain("liquidation");
    expect(t).toContain("morpho");
    expect(t.length).toBeGreaterThan(3);
  });
});

describe("need phrase leads", () => {
  it("spells chain prefixes out", () => {
    expect(needPhrase("sol-token-verdict")).toBe("solana-token-verdict");
    expect(needPhrase("rh-stock-verify")).toBe("robinhood-stock-verify");
    expect(needPhrase("b20-gate")).toBe("b20-gate");
  });
  it("the phrase is the first indexed tag when the hand-written lead is one word or a chain", () => {
    expect(tagsFor({ id: "sol-token-verdict", category: "Onchain" })[0]).toBe("solana-token-verdict");
    expect(tagsFor({ id: "eth-safe-swap", category: "Onchain" })[0]).toBe("ethereum-safe-swap");
    expect(tagsFor({ id: "web-search", category: "Utility" })[0]).toBe("web-search");
  });
  it("a hand-written phrase lead keeps first place", () => {
    expect(tagsFor({ id: "token-risk", category: "Onchain" })[0]).toBe("token-safety");
    expect(tagsFor({ id: "token-balance", category: "Onchain" })[0]).toBe("erc20-balance");
    expect(tagsFor({ id: "base-block", category: "Onchain" })[0]).toBe("block-number");
  });
  it("no chain abbreviation wastes an indexed slot", () => {
    const t = tagsFor({ id: "sol-token-verdict", category: "Onchain" }).slice(0, INDEXED_TAGS);
    expect(t).not.toContain("sol");
    expect(t).toContain("solana");
  });
});

describe("token-safety heroes lead with the words agents search for", () => {
  // Measured 2026-12-25 on CDP Bazaar: token-verdict (most payers in the
  // category) was absent from "token safety honeypot", "rug check" and
  // "is this token safe"; the indexer keeps only the first five tags.
  it.each(["token-verdict", "sol-token-verdict", "arb-token-verdict"])("%s", (id) => {
    const s = SERVICES.find((x) => x.id === id)!;
    expect(s.description.startsWith("Token safety check, honeypot check and rug check")).toBe(true);
    const first5 = tagsFor(s).slice(0, 5);
    for (const t of ["token-safety", "honeypot-check", "rug-check"]) expect(first5).toContain(t);
  });
});
