import { describe, it, expect } from "vitest";
import { agentRegistration, ERC8004_REGISTRY, AGENT_URI_PATH } from "@/lib/erc8004";

const O = "https://402.com.tr";

describe("ERC-8004 registration file", () => {
  it("has the registration-v1 shape with our endpoints on our own origin", () => {
    const r = agentRegistration(O, null);
    expect(r.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(r.name).toBe("x402 Bazaar");
    expect(r.x402Support).toBe(true);
    expect(r.active).toBe(true);
    for (const s of r.services) if (s.name !== "email") expect(s.endpoint.startsWith(O)).toBe(true);
    expect(r.services.find((s) => s.name === "A2A")?.endpoint).toBe(`${O}/.well-known/agent-card.json`);
    expect(r.description).toContain("eth-safe-swap");
    expect(r.description).toContain("/api/credits/ethereum");
    expect(r.registrations).toEqual([]);
    expect(agentRegistration(O).registrations[0].agentId).toBe(1241978);
    expect(AGENT_URI_PATH).toBe("/.well-known/agent-registration.json");
  });
  it("lists the on-chain registration once an agentId exists", () => {
    expect(agentRegistration(O, 42).registrations).toEqual([{ agentId: 42, agentRegistry: `eip155:8453:${ERC8004_REGISTRY}` }]);
  });
});
