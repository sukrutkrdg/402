import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/mcp-server-card/route";

describe("/api/mcp-server-card size", () => {
  it("stays well under the 256 KB indexers read, and lists every tool", async () => {
    const r = GET();
    const text = await r.text();
    expect(Buffer.byteLength(text)).toBeLessThan(230_000);
    const j = JSON.parse(text) as { tools: Array<{ name: string; inputSchema: unknown }> };
    expect(j.tools.length).toBeGreaterThan(250);
    expect(j.tools.every((t) => t.name && t.inputSchema)).toBe(true);
  });
});
