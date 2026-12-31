import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/bankr-launch", () => ({ bankrLaunch: async () => null, top10Excluding: () => null }));
const gp = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));
vi.mock("@/lib/goplus-auth", () => ({ goPlusGetJson: async (u: string) => ({ code: 1, result: gp.row ? { [u.split("=").pop()!.toLowerCase()]: gp.row } : {} }) }));

import { evmTokenVerdict } from "@/lib/arb-services";
import { swapVerdict } from "@/lib/onchain-sell-check";

const POOL = "0x" + "99".repeat(20);
const H = [1, 2, 3, 4].map((n) => "0x" + String(n).repeat(40));
const one = "0x" + "1".padStart(64, "0"), w = (n: number) => "0x" + n.toString(16).padStart(64, "0");
// What GoPlus returns for USDC on Optimism: no is_honeypot, blank taxes.
const row = { token_symbol: "USDC", buy_tax: "", sell_tax: "", is_proxy: "1", is_open_source: "1", holder_count: "676756", holders: H.map((address) => ({ address, percent: "0.01", is_contract: 0 })) };

let n = 0;
interface Chain { liquidity?: number; empty?: string[]; refuse?: string[]; answer?: string; received?: number | null; dexStatus?: number }
async function ask(chain: Chain = {}, o: object = {}) {
  const token = "0x" + (0xabc000 + ++n).toString(16).padStart(40, "0");
  gp.row = { ...row, ...o };
  const { liquidity = 2_800_000, empty = [], refuse = [], answer = one, received = 1000, dexStatus = 200 } = chain;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = url instanceof Request ? url.url : String(url);
    if (u.includes("dexscreener")) return new Response(JSON.stringify([{ chainId: "optimism", pairAddress: POOL, baseToken: { address: token }, liquidity: { usd: liquidity } }]), { status: dexStatus });
    const q = JSON.parse(String(init?.body ?? (await (url as Request).text())));
    const say = (r: object) => new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, ...r }), { headers: { "content-type": "application/json" } });
    const no = say.bind(null, { error: { code: 3, message: "execution reverted" } });
    if (q.method === "eth_simulateV1") return received === null ? no() : say({ result: [{ calls: [{ status: "0x1", returnData: w(5000) }, { status: "0x1", returnData: one }, { status: "0x1", returnData: w(5000 + received) }] }] });
    const { data, from } = q.params[0];
    if (data.startsWith("0x70a08231")) return say({ result: w(empty.some((e) => data.endsWith(e.slice(2))) ? 0 : 1_000_000) });
    if (data.startsWith("0xa9059cbb")) return refuse.includes(from) ? no() : say({ result: answer });
    if (data.startsWith("0x5c975abb") || data.startsWith("0xfe575a87")) return say({ result: w(0) });
    return no();
  });
  return (await evmTokenVerdict({ goplusId: "10", key: "optimism", name: "Optimism" }, { address: token })) as unknown as { verdict: string; confidence: string; reasons: string[]; receipt: { refundable: boolean }; detail: { onchainSellCheck?: Record<string, unknown> } };
}

describe("on-chain sell check, the second source", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it("answers CAUTION, never SAFE, and says first what was not tested", async () => {
    const r = await ask();
    expect(r).toMatchObject({ verdict: "CAUTION", confidence: "medium", receipt: { refundable: false } });
    expect(r.reasons[0]).toMatch(/No full honeypot test.*4 of 4 large holders.*0% was lost to tax/);
    expect(r.reasons.join()).toMatch(/pausable/);
    expect(r.reasons.join()).toMatch(/blacklisted/);
    expect((await ask({}, { is_proxy: "0" })).verdict).toBe("CAUTION");
  });

  it("skips holders that emptied their wallet, and accepts tokens that return nothing", async () => {
    expect((await ask({ empty: H.slice(0, 2) })).detail.onchainSellCheck).toMatchObject({ tested: 2, passed: 2 });
    expect((await ask({ answer: "0x" })).verdict).toBe("CAUTION");
  });

  it("says when the tax could not be measured, and AVOID when it eats the transfer", async () => {
    expect((await ask({ received: null })).reasons[0]).toMatch(/tax could not be measured/);
    expect(await ask({ received: 100 })).toMatchObject({ verdict: "AVOID" });
  });

  it.each<[string, Chain, object]>([
    ["holders cannot send", { refuse: H }, {}],
    ["only half of them can", { refuse: H.slice(0, 2) }, {}],
    ["transfer answers false", { answer: w(0) }, {}],
    ["only one wallet still holds it", { empty: H.slice(0, 3) }, {}],
    ["little liquidity", { liquidity: 10_000 }, {}],
    ["no pool data", { dexStatus: 500 }, {}],
    ["few holders", {}, { holder_count: "900" }],
    ["no holder list", {}, { holders: [] }],
  ])("stays UNKNOWN and refundable: %s", async (_n, chain, o) => {
    expect(await ask(chain, o)).toMatchObject({ verdict: "UNKNOWN", receipt: { refundable: true } });
  });

  it("does not run when GoPlus did test the token", async () => {
    expect((await ask({}, { is_honeypot: "0", sell_tax: "0" })).detail.onchainSellCheck).toBeUndefined();
    expect((await ask({}, { is_honeypot: "1" })).verdict).toBe("AVOID");
  });

  it("does not let a guarded swap through", async () => {
    expect(swapVerdict((await ask()) as never)).toMatchObject({ verdict: "UNKNOWN", confidence: "low" });
    expect(swapVerdict((await ask({ received: 100 })) as never)).toMatchObject({ verdict: "AVOID" });
    expect(swapVerdict((await ask({}, { is_honeypot: "0", sell_tax: "0" })) as never)).toMatchObject({ verdict: "CAUTION" });
  });
});
