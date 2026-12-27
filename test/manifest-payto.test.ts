import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

// An agent compares networks[].payTo with the 402 challenge before it signs
// (asked by LCX, 27 Dec 2026): Base must carry its payTo, like Solana does.
describe("manifest networks carry the payTo for Base", () => {
  it("lists the Base payTo from PAY_TO_ADDRESS", async () => {
    const prev = process.env.PAY_TO_ADDRESS;
    process.env.PAY_TO_ADDRESS = "0x973a31858f4d2125f48c880542da11a2796f12d6";
    try {
      const { GET } = await import("@/app/api/catalog/route");
      const j = (await GET().json()) as { networks: { network?: string; payTo?: string }[] };
      const baseNet = j.networks.find((n) => n.network === "eip155:8453");
      expect(baseNet?.payTo).toBe("0x973a31858f4d2125f48c880542da11a2796f12d6");
      const ethNet = j.networks.find((n) => n.network === "eip155:1");
      expect(ethNet?.payTo).toBe("0x973a31858f4d2125f48c880542da11a2796f12d6");
    } finally {
      if (prev === undefined) delete process.env.PAY_TO_ADDRESS; else process.env.PAY_TO_ADDRESS = prev;
    }
  }, 60_000);
});
