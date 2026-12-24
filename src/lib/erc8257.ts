/**
 * ERC-8257 (Agent Tool Registry) manifests for our hero tools.
 *
 * ERC-8257 is an onchain registry of agent tools (OpenSea's ToolRegistry,
 * 0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1 on Base). A tool is registered
 * with `registerTool(metadataURI, manifestHash, accessPredicate)`, where the
 * manifest is served at /.well-known/ai-tool/<slug>.json and
 * manifestHash = keccak256(JCS(manifest)) (RFC 8785).
 *
 * This module only BUILDS the manifests (served by the route of the same
 * path). Registering is one transaction per tool, signed by the wallet named
 * in `creatorAddress` — the owner does that, never this server.
 */

import { keccak256, toHex } from "viem";
import { getService } from "./catalog";
import { priceMills } from "./price";
import { USDC_BASE } from "./config";

export const ERC8257_TYPE = "https://ercs.ethereum.org/ERCS/erc-8257#tool-manifest-v1";

/** Our hero tools: the ones worth an onchain listing. Slug = service id. */
export const ERC8257_TOOLS: Record<string, { tags: string[] }> = {
  "token-verdict": { tags: ["security", "defi", "trading"] },
  "pre-trade-gate": { tags: ["security", "defi", "trading"] },
  "safe-swap": { tags: ["defi", "trading", "security"] },
  "sol-token-verdict": { tags: ["security", "defi", "trading"] },
  "sol-safe-swap": { tags: ["defi", "trading", "security"] },
};

/** RFC 8785 JSON Canonicalization for the JSON we emit (strings, integers, bools, arrays, objects). */
export function jcs(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(typeof v === "string" ? v.normalize("NFC") : v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("non-finite number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(jcs).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    // JCS sorts by UTF-16 code units, which is what the default sort compares.
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k.normalize("NFC"))}:${jcs(o[k])}`).join(",")}}`;
  }
  throw new Error(`unsupported JSON value: ${typeof v}`);
}

export function manifestHash(manifest: unknown): `0x${string}` {
  return keccak256(toHex(jcs(manifest)));
}

const clip = (s: string, n: number) => {
  const cps = [...s.normalize("NFC")];
  return cps.length <= n ? cps.join("") : `${cps.slice(0, n - 1).join("").trimEnd()}…`;
};

/** The manifest for one tool, or null when it is not one of ours to list. Pure given the catalog. */
export function toolManifest(slug: string, origin: string, creator: string): Record<string, unknown> | null {
  if (!ERC8257_TOOLS[slug]) return null;
  const s = getService(slug);
  if (!s || !/^0x[0-9a-fA-F]{40}$/.test(creator)) return null;
  const properties: Record<string, unknown> = {};
  for (const p of s.params) properties[p.name] = { type: "string", description: clip(`${p.label}. e.g. ${p.placeholder}`, 200) };
  const required = s.params.filter((p) => p.required).map((p) => p.name);
  const micro = priceMills(s.price) * 1000; // mills → USDC base units (6 dp)
  const owner = creator.toLowerCase();
  return {
    type: ERC8257_TYPE,
    name: clip(`x402 Bazaar — ${s.name}`, 128),
    description: clip(`${s.tagline} ${s.description}`, 500),
    endpoint: `${origin}/api/x402/${s.id}`,
    inputs: { type: "object", properties, ...(required.length ? { required } : {}) },
    outputs: { type: "object" },
    creatorAddress: owner,
    version: "1.0.0",
    image: `${origin}/icon`,
    tags: ERC8257_TOOLS[slug].tags,
    ...(micro > 0
      ? {
          pricing: [
            {
              amount: String(micro),
              asset: `eip155:8453/erc20:${USDC_BASE.toLowerCase()}`,
              recipient: `eip155:8453:${owner}`,
              protocol: "x402",
            },
          ],
        }
      : {}),
  };
}
