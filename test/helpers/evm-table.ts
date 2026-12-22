import { readFileSync } from "node:fs";

/**
 * The services catalog/evm.ts builds from the chain table, read from source like
 * the other static catalogue readers (no server-only imports): for every chain in
 * evm-chains.ts, <prefix>-token-verdict ($0.03) and <prefix>-safe-swap ($0.04),
 * hidden while the chain is not listed.
 */
export function evmTableServices(): { id: string; price: string; hidden: boolean; category: string; params: { name: string; label: string; placeholder: string; required?: boolean }[] }[] {
  const src = readFileSync(new URL("../../src/lib/evm-chains.ts", import.meta.url), "utf8");
  const body = src.split("export const EVM_CHAINS")[1] ?? "";
  const out: ReturnType<typeof evmTableServices> = [];
  for (const chunk of body.split(/\r?\n {2}\{\r?\n/).slice(1)) {
    const prefix = chunk.match(/^\s*prefix:\s*"([\w-]+)"/m)?.[1];
    const name = chunk.match(/^\s*name:\s*"([^"]+)"/m)?.[1];
    const listed = /^\s*listed:\s*true/m.test(chunk);
    if (!prefix || !name) continue;
    out.push({ id: `${prefix}-token-verdict`, price: "$0.03", hidden: !listed, category: name, params: [{ name: "address", label: `${name} token address`, placeholder: "0x…", required: true }] });
    out.push({
      id: `${prefix}-safe-swap`,
      price: "$0.04",
      hidden: !listed,
      category: name,
      params: ["sell", "buy", "amount", "taker"].map((n) => ({ name: n, label: n, placeholder: "", required: true })),
    });
  }
  return out;
}
