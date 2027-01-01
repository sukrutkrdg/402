import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SERVICES } from "@/lib/services";
import { TEMPO_USDC, soldOverMpp, tempoSnippet } from "@/lib/mpp-info";

vi.mock("server-only", () => ({}));

/** Every machine-readable file that says how to pay us. */
const FILES: Record<string, () => Promise<Response>> = {
  manifest: async () => (await import("@/app/api/catalog/route")).GET(),
  llms: async () => (await import("@/app/api/llms/route")).GET(),
  openapi: async () => (await import("@/app/api/openapi/route")).GET(),
  mcpCard: async () => (await import("@/app/api/mcp-server-card/route")).GET(),
  agentCard: async () => (await import("@/app/api/a2a/card/route")).GET(),
  partnerKit: async () => (await import("@/app/api/partner-kit/route")).GET(),
};

describe("paying from Tempo, as told to agents", () => {
  beforeEach(() => vi.stubEnv("PAY_TO_ADDRESS", "0x973a31858f4d2125f48c880542da11a2796f12d6"));
  afterEach(() => vi.unstubAllEnvs());

  it.each(Object.keys(FILES))("%s names the MPP route only while it takes payments", async (name) => {
    vi.stubEnv("MPP_SECRET_KEY", "k".repeat(32));
    expect(await (await FILES[name]()).text()).toMatch(/\/api\/mpp\//);
    vi.stubEnv("MPP_SECRET_KEY", "");
    const off = await (await FILES[name]()).text();
    expect(off).not.toMatch(/\/api\/mpp\/|over MPP|via MPP/);
    expect(off).not.toContain("${");
  }, 60_000);

  it("gives the network, asset and wallet to compare with the challenge", async () => {
    vi.stubEnv("MPP_SECRET_KEY", "k".repeat(32));
    const j = await (await FILES.manifest()).json();
    expect(j.networks.find((n: { chain: string }) => n.chain === "Tempo")).toEqual({
      chain: "Tempo",
      network: "eip155:4217",
      asset: TEMPO_USDC,
      payTo: "0x973a31858f4d2125f48c880542da11a2796f12d6",
      settlement: "mpp-charge",
      endpoint: expect.stringMatching(/^https?:\/\/[^/]+\/api\/mpp\/\{service\}$/),
    });
    expect(j.networks[0].chain).toBe("Base");
  }, 60_000);

  it("leaves out only the credit packs", () => {
    expect(SERVICES.filter((s) => !soldOverMpp(s.id)).map((s) => s.id)).toEqual(["buy-credits"]);
    expect(tempoSnippet("https://402.com.tr/api/mpp/web-search?query=x")).toContain('fetch("https://402.com.tr/api/mpp/web-search?query=x")');
  });
});
