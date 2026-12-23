import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The LiFi paths (stock-safe-swap, bridge-route) return transactions the
// user signs: like base-swap, they carry our ERC-8021 Builder Code suffix.
// Mainnet eth_call simulations (LiFi Diamond: okx, nordstern stock route,
// across, relay, stargateV2, layerswap) gave identical results with and
// without the suffix before this was turned on.
const src = (f: string) => readFileSync(f, "utf8");

describe("Builder Code on LiFi transactions", () => {
  it("stock-safe-swap suffixes the returned transaction data", () => {
    const s = src("src/lib/stock-safe-swap.ts");
    expect(s).toMatch(/import \{ withBuilderCode \} from "\.\/builder-attribution"/);
    expect(s).toMatch(/data: tx\.data \? withBuilderCode\(tx\.data\) : tx\.data/);
  });
  it("bridge-route suffixes the returned transaction data", () => {
    const s = src("src/lib/bridge-route.ts");
    expect(s).toMatch(/import \{ withBuilderCode \} from "\.\/builder-attribution"/);
    expect(s).toMatch(/data: body\.transactionRequest\.data \? withBuilderCode\(body\.transactionRequest\.data\)/);
  });
  it("the guard still reads the unsuffixed LiFi data (payout check runs first)", () => {
    const s = src("src/lib/stock-safe-swap.ts");
    expect(s.indexOf("guardLifiTransaction(q,")).toBeLessThan(s.indexOf("withBuilderCode(tx.data)"));
  });
});
