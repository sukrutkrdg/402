import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { exampleInputFor, staticOutputExample, staticOutputExampleIds, type ExampleService } from "../src/lib/discovery-examples";
import { SERVICES } from "../src/lib/services";
import { EVM_CHAINS } from "../src/lib/evm-chains";

/**
 * The declared example is the only instruction an agent gets before it pays, and
 * a wrong one costs a customer silently: the call errors, and nothing tells us.
 *
 * Both failures this guards against were live in August 2026. Every parameter
 * whose NAME matched /address|token|wallet|contract|owner|spender/ was declared
 * as the USDC contract — so 54 examples put a token where a wallet belongs, and
 * all 29 B20 endpoints advertised USDC, which is not a B20 and makes each one
 * answer "not a B20 token". The rest were declared as their UI placeholder, so
 * 34 read `hash: "0x… 32-byte tx hash"` — an ellipsis is not a value.
 *
 * Services are parsed out of the source rather than imported: the registry pulls
 * in every server-only handler behind it.
 */
function parseServices(): ExampleService[] {
  const dir = new URL("../src/lib/catalog/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "types.ts" && f !== "index.ts");
  const out: ExampleService[] = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    const chunks = src.split(/\r?\n {2}\{\r?\n/).slice(1);
    for (const chunk of chunks) {
      const body = chunk.split(/\r?\n {2}\},?\r?\n/)[0];
      const id = body.match(/^\s*id:\s*"([\w-]+)",/m)?.[1];
      if (!id || /^\s*\/\//.test(body)) continue;
      const params: ExampleService["params"] = [...body.matchAll(/\{[^{}]*\bname:\s*"(\w+)"[^{}]*\}/g)].map((m) => ({
        name: m[1],
        label: m[0].match(/label:\s*"([^"]*)"/)?.[1] ?? "",
        placeholder: m[0].match(/placeholder:\s*"([^"]*)"/)?.[1] ?? "",
        required: /required:\s*true/.test(m[0]),
      }));
      out.push({ id, category: body.match(/^\s*category:\s*"([^"]+)"/m)?.[1], params });
    }
  }
  return out;
}

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** Contract addresses that must never be offered as somebody's wallet. */
const TOKENS = [USDC, "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", "0xb20000000000000000000186a08e781c38059eec"];

describe("declared examples are callable", () => {
  it("parses the registry", () => {
    const services = parseServices();
    expect(services.length).toBeGreaterThan(100);
    for (const known of ["token-risk", "b20-supply", "base-tx", "wallet-summary"]) {
      expect(services.map((s) => s.id)).toContain(known);
    }
  });

  it("gives every required parameter a value", () => {
    // A required parameter left out of the example makes the example unrunnable,
    // which is the whole failure this file exists to prevent.
    const missing: string[] = [];
    for (const s of parseServices()) {
      const ex = exampleInputFor(s) ?? {};
      for (const p of s.params) if (p.required && !ex[p.name]) missing.push(`${s.id}.${p.name}`);
    }
    expect(missing, `no example value: ${missing.join(", ")}`).toEqual([]);
  });

  it("declares a value of the right SHAPE for every parameter", () => {
    // Deliberately not the generator's own hint regex — checking a regex with the
    // same regex is how `e.g. 20480` and `csv | tsv | json | md` shipped as
    // declared values, both on required parameters, both throwing on first call.
    // These assertions describe what the handler will accept instead.
    const bad: string[] = [];
    const isAddr = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v);
    for (const s of parseServices()) {
      for (const [name, v] of Object.entries(exampleInputFor(s) ?? {})) {
        if (v.trim() === "") { bad.push(`${s.id}.${name} is blank`); continue; }
        // `from`/`to` are addresses only when they look like one — on fx-convert
        // they are currency codes, on file-convert file formats.
        if (/^(address|addresses|token|tokens|contract|wallet|owner|spender|pair|vault|paymaster|from|to|operator|payer|receiver|executor|caller)$/i.test(name) && /^0x/.test(v)) {
          if (!v.split(",").every((part) => isAddr(part.trim()))) bad.push(`${s.id}.${name}="${v}" is not an address list`);
        } else if (/^(hash|tx)$/i.test(name)) {
          if (!/^0x[0-9a-fA-F]{64}$/.test(v)) bad.push(`${s.id}.${name}="${v}" is not a 32-byte hash`);
        } else if (name === "block" && /^(latest|pending|finalized|safe|earliest)$/.test(v)) {
          /* a block tag is as valid as a number */
        } else if (/^(days|size|amount|amountUsd|count|bytes|ttlDays|threshold|limit|maxHealth|dropPct|block|policy|tier|maxChars)$/i.test(name)) {
          if (!Number.isFinite(Number(v))) bad.push(`${s.id}.${name}="${v}" is not a number`);
        } else if (/^(url|webhook)$/i.test(name)) {
          if (!/^https?:\/\/[^\s]+$/.test(v)) bad.push(`${s.id}.${name}="${v}" is not a URL`);
          // example.com serves exactly one page. Any path under it is a 404, and
          // url-extract declared example.com/article — shaped like a URL, and an
          // error for every agent that followed it.
          if (/^https?:\/\/(www\.)?example\.(com|org|net)\/./.test(v)) bad.push(`${s.id}.${name}="${v}" is a 404`);
        } else if (/…|\.\.\.|\be\.g\.|\s\|\s/.test(v)) {
          bad.push(`${s.id}.${name}="${v}" reads as a form hint`);
        }
      }
    }
    expect(bad, `unusable declared values: ${bad.join("; ")}`).toEqual([]);
  });

  it("declares the values we specifically got wrong before", () => {
    // A golden list, so the classification cannot silently regress behind a rule
    // change. Each entry is an endpoint that was published with a value its own
    // handler rejects.
    const byId = new Map(parseServices().map((s) => [s.id, exampleInputFor(s) ?? {}]));
    const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".toLowerCase();
    // Its whole subject is whether an EOA has delegated; a token contract is not one.
    expect(byId.get("wallet-delegation")?.wallet?.toLowerCase()).not.toBe(usdc);
    for (const id of ["safe-check", "address-trust", "address-intel", "sanctions", "compliance-check", "base-nonce"]) {
      expect(byId.get(id)?.address?.toLowerCase(), `${id} screens an account, not a token`).not.toBe(usdc);
    }
    // Required, and previously declared as the list of accepted formats.
    expect(byId.get("file-convert")?.from).toBe("csv");
    expect(byId.get("file-convert")?.to).toBe("json");
    expect(Number(byId.get("file-slot")?.bytes)).toBeGreaterThan(0);
    // A spender is a contract to revoke, never the caller's own wallet.
    expect(byId.get("revoke-builder")?.spender?.toLowerCase()).not.toBe(byId.get("revoke-builder")?.wallet?.toLowerCase());
  });

  it("declares the same subject in both halves of an example", () => {
    // An input naming USDC beside an output captured from DEGEN tells an agent
    // the example is not reproducible.
    const mismatched: string[] = [];
    for (const s of parseServices()) {
      const inAddr = (exampleInputFor(s) ?? {}).address?.toLowerCase();
      const outAddr = (staticOutputExample(s.id) ?? {}).address;
      if (inAddr && typeof outAddr === "string" && /^0x/.test(outAddr) && inAddr !== outAddr.toLowerCase()) {
        mismatched.push(`${s.id}: in ${inAddr.slice(0, 10)}… out ${outAddr.slice(0, 10)}…`);
      }
    }
    expect(mismatched, `example input and output disagree: ${mismatched.join("; ")}`).toEqual([]);
  });

  it("never offers a token contract where a wallet belongs", () => {
    const wrong: string[] = [];
    for (const s of parseServices()) {
      const ex = exampleInputFor(s) ?? {};
      for (const p of s.params) {
        const v = ex[p.name];
        if (!v) continue;
        const walletish = /wallet|holder|payer|borrower|victim|account|safe/i.test(p.label);
        if (walletish && TOKENS.some((t) => v.toLowerCase().includes(t.toLowerCase()))) {
          wrong.push(`${s.id}.${p.name} (label "${p.label}")`);
        }
      }
    }
    expect(wrong, `token contract declared as a wallet: ${wrong.join(", ")}`).toEqual([]);
  });

  it("never sends USDC to a B20 endpoint", () => {
    // USDC is a plain ERC-20. Every B20 endpoint answers "not a B20 token" for
    // it, so the example makes a working endpoint look broken.
    const wrong: string[] = [];
    for (const s of parseServices()) {
      if (s.category !== "B20") continue;
      for (const [name, v] of Object.entries(exampleInputFor(s) ?? {})) {
        if (v.toLowerCase().includes(USDC.toLowerCase())) wrong.push(`${s.id}.${name}`);
      }
    }
    expect(wrong, `USDC is not a B20: ${wrong.join(", ")}`).toEqual([]);
  });
});

/** Answers we do not have a real capture of yet. */
const NO_EXAMPLE_YET = new Set<string>(["spend-audit", "whale-flow", "wallet-activity", "wallet-nfts", "b20-portfolio", "b20-launch-radar", "ai-wallet-security", "nft-floor", "onramp-quote", "onramp-coverage", "log-analyze", "morpho-liquidatable", "gas-payer", "paymaster-check", "url-to-json", "web-search", "web-extract"]);

describe("static output examples", () => {
  it("belong to services that still exist", () => {
    // The per-chain services come from a table, not from the registry source this file parses.
    const ids = new Set([...parseServices().map((s) => s.id), ...EVM_CHAINS.flatMap((c) => [`${c.prefix}-token-verdict`, `${c.prefix}-safe-swap`])]);
    const orphans = staticOutputExampleIds().filter((id) => !ids.has(id));
    expect(orphans, `example for a service that is gone: ${orphans.join(", ")}`).toEqual([]);
  });

  it("exist for every service we list", () => {
    // 210 of 289 listings had none on 2027-01-01, and the searches buyers run ranked us below sellers that show one.
    const without = SERVICES.filter((s) => !s.hidden && !staticOutputExample(s.id)).map((s) => s.id);
    expect(without.filter((id) => !NO_EXAMPLE_YET.has(id)), "add a real answer to src/lib/output-examples.ts").toEqual([]);
  });

  it("stay short, and carry no transaction to sign and no long-lived secret", () => {
    for (const id of staticOutputExampleIds()) {
      const text = JSON.stringify(staticOutputExample(id));
      expect(text.length, `${id} is too long for a listing`).toBeLessThan(1200);
      expect(text, `${id} carries calldata`).not.toMatch(/0x[0-9a-fA-F]{80,}/);
      expect(text, `${id} carries a signed link`).not.toMatch(/X-Amz-|Signature=|sk_live|Bearer /);
    }
  });

  it("never read like an instruction to the agent that finds them", () => {
    // Coinbase removes a listing whose metadata could steer an agent.
    for (const s of SERVICES) {
      const text = JSON.stringify([staticOutputExample(s.id), exampleInputFor(s)]);
      expect(text, s.id).not.toMatch(/ignore (all )?(previous|prior|your)|system prompt|disregard (all|the)/i);
    }
  });

  it("carry no frozen timestamp", () => {
    // A captured "checkedAt" would advertise the day this file was written for
    // as long as it ships — a stale date reads as an abandoned endpoint.
    const stale: string[] = [];
    for (const id of staticOutputExampleIds()) {
      for (const k of Object.keys(staticOutputExample(id) ?? {})) {
        // guardSince counts: for a caller it is when their own guard went up,
        // but in a captured example it is only when the capture ran.
        if (/^(checkedAt|generatedAt|at|guardSince)$/.test(k)) stale.push(`${id}.${k}`);
      }
    }
    expect(stale, `drop these frozen stamps: ${stale.join(", ")}`).toEqual([]);
  });

  it("answer something, rather than echoing the call back", () => {
    // The oracle reads output_keys. An example made only of the parameters it
    // was called with is the "returns nothing" that got us skipped in the first
    // place, so each one has to carry at least one key the caller did not send.
    const byId = new Map(parseServices().map((s) => [s.id, new Set(s.params.map((p) => p.name))]));
    const thin: string[] = [];
    for (const id of staticOutputExampleIds()) {
      const keys = Object.keys(staticOutputExample(id) ?? {});
      const answered = keys.filter((k) => !byId.get(id)?.has(k));
      if (answered.length === 0) thin.push(`${id} (${keys.join(",") || "empty"})`);
    }
    expect(thin, `only echoes its input: ${thin.join(", ")}`).toEqual([]);
  });
});
