import { describe, it, expect, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { agentCard, handleA2a, routeRequest, callPlan, A2A_SKILLS } from "@/lib/a2a";
import { getService } from "@/lib/catalog";

const O = "https://402.com.tr";
let n = 0;
const ids = () => `id-${++n}`;

describe("A2A agent card", () => {
  it("speaks v0.3 and v1.0 and points at our JSON-RPC endpoint", () => {
    const c = agentCard(O);
    expect(c.protocolVersion).toBe("0.3.0");
    expect(c.url).toBe(`${O}/api/a2a`);
    expect(c.preferredTransport).toBe("JSONRPC");
    expect(c.supportedInterfaces[0]).toEqual({ url: `${O}/api/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" });
    expect(c.skills.length).toBe(A2A_SKILLS.length);
    for (const s of c.skills) {
      expect(s.id && s.name && s.description).toBeTruthy();
      expect(s.tags.length).toBeGreaterThan(0);
      expect("service" in s).toBe(false);
    }
  });
  it("every skill maps to a real catalog service", () => {
    for (const s of A2A_SKILLS) expect(getService(s.service), s.service).toBeTruthy();
  });
});

describe("routing", () => {
  it("sends an EVM address to token-verdict", () => {
    const r = routeRequest("is 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed a honeypot?");
    expect(r.skill.id).toBe("token-verdict");
    expect(r.address).toBe("0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed");
  });
  it("sends a Solana mint to sol-token-verdict", () => {
    const r = routeRequest("check DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    expect(r.skill.id).toBe("sol-token-verdict");
    expect(r.address).toBe("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  });
  it("sends swaps to the right chain", () => {
    expect(routeRequest("swap 10 USDC to ETH").skill.id).toBe("safe-swap");
    expect(routeRequest("swap 10 USDC to SOL on solana").skill.id).toBe("sol-safe-swap");
    expect(routeRequest("swap 50 USDC to LINK on ethereum").skill.id).toBe("eth-safe-swap");
    expect(routeRequest("swap 25 USDC to WETH on arbitrum").skill.id).toBe("arb-safe-swap");
    expect(routeRequest("buy tokenized NVDA stock").skill.id).toBe("stock-safe-swap");
  });
  it("honours Ethereum, Arbitrum, Base Earn and gate requests", () => {
    expect(routeRequest("ethereum token 0x514910771AF9Ca656af840dff83E8264EcF986CA").skill.id).toBe("eth-token-verdict");
    expect(routeRequest("arbitrum token 0x912CE59144191C1204E64559FE8253a0e49E6548").skill.id).toBe("arb-token-verdict");
    expect(routeRequest("should my agent buy 0x912CE59144191C1204E64559FE8253a0e49E6548").skill.id).toBe("pre-trade-gate");
    expect(routeRequest("deposit 100 USDC into Base Earn vault for 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045").skill.id).toBe("safe-earn");
    expect(callPlan(O, "deposit 100 USDC into Base Earn vault for 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045").url).toContain(
      "/api/x402/safe-earn?wallet=0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    );
  });
  it("never turns a question about a protocol into a deposit, and a withdrawal into one either", () => {
    const W = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
    expect(routeRequest(`is my morpho position at ${W} safe`).skill.id).not.toBe("safe-earn");
    expect(routeRequest("what is upshift").skill.id).not.toBe("safe-earn");
    expect(callPlan(O, `withdraw 100 USDC from my morpho vault for ${W}`).url).toContain("action=withdraw");
    expect(callPlan(O, `deposit 100 USDC into the vault for ${W}`).url).toContain("action=deposit");
  });
  it("builds a ready URL with the address filled in and the real price", () => {
    const p = callPlan(O, "is 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed safe");
    expect(p.url).toBe(`${O}/api/x402/token-verdict?address=0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed`);
    expect(p.price).toBe(getService("token-verdict")!.price);
    expect(p.payment.ethereumCredits).toContain("/api/credits/ethereum");
    const sol = callPlan(O, "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    expect(sol.url).toContain("mint=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  });
  it("offers a free trial only where the service has one", () => {
    expect(callPlan(O, "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed").payment.freeTrial).toBeTruthy();
    expect(getService("pre-trade-gate")!.noFreeTier).toBe(true);
    expect("freeTrial" in callPlan(O, "should my agent buy 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed").payment).toBe(false);
  });
});

describe("JSON-RPC", () => {
  const msg = (text: string) => ({ message: { role: "user", messageId: "m1", parts: [{ kind: "text", text }] } });

  it("answers v0.3 message/send with a kind-tagged agent message", () => {
    const r = handleA2a(O, { jsonrpc: "2.0", id: 7, method: "message/send", params: msg("honeypot? 0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed") }, ids) as any;
    expect(r.id).toBe(7);
    expect(r.result.kind).toBe("message");
    expect(r.result.role).toBe("agent");
    expect(r.result.parts[0].kind).toBe("text");
    expect(r.result.parts[1].data.skill).toBe("token-verdict");
  });
  it("answers v1.0 SendMessage with ROLE_AGENT and oneof parts", () => {
    const r = handleA2a(O, { jsonrpc: "2.0", id: "a", method: "SendMessage", params: { message: { role: "ROLE_USER", messageId: "m", parts: [{ text: "swap 5 USDC to ETH" }] } } }, ids) as any;
    expect(r.result.message.role).toBe("ROLE_AGENT");
    expect(typeof r.result.message.parts[0].text).toBe("string");
    expect(r.result.message.parts[1].data.skill).toBe("safe-swap");
  });
  it("keeps the caller's contextId", () => {
    const r = handleA2a(O, { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { contextId: "ctx-9", parts: [{ kind: "text", text: "hi" }] } } }, ids) as any;
    expect(r.result.contextId).toBe("ctx-9");
  });
  it("returns JSON-RPC errors for bad input", () => {
    expect((handleA2a(O, null) as any).error.code).toBe(-32600);
    expect((handleA2a(O, { jsonrpc: "1.0", method: "message/send" }) as any).error.code).toBe(-32600);
    expect((handleA2a(O, { jsonrpc: "2.0", id: 1, method: "nope" }) as any).error.code).toBe(-32601);
    expect((handleA2a(O, { jsonrpc: "2.0", id: 1, method: "tasks/get", params: {} }) as any).error.code).toBe(-32001);
    expect((handleA2a(O, { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { parts: [] } } }) as any).error.code).toBe(-32602);
  });
});
