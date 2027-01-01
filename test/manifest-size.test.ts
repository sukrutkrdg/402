import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * /.well-known/x402 (rewritten to /api/catalog) is read by automated x402
 * indexers, and many truncate a manifest read at 256 KB — a longer document
 * stops parsing and the whole listing is dropped before any route is probed
 * (reported to us 2026-12-22). Every service added grows it by ~0.7 KB, so the
 * budget sits well under the cut: when this fails, trim the manifest (or move
 * the full records to a paged/linked document), never raise it past 240 KB.
 */
export const MANIFEST_BUDGET_BYTES = 230_000;
const INDEXER_CUT_BYTES = 256 * 1024;

describe("the x402 manifest stays readable by indexers", () => {
  it("is under the size budget, valid JSON and open to any origin", async () => {
    // As in production, where the key puts geocode on the list.
    vi.stubEnv("GEOAPIFY_API_KEY", "k-test");
    vi.stubEnv("MPP_SECRET_KEY", "k".repeat(32));
    const { GET } = await import("@/app/api/catalog/route");
    const res = GET();
    const body = await res.text();
    const bytes = Buffer.byteLength(body);
    expect(bytes, `manifest is ${bytes} bytes`).toBeLessThan(MANIFEST_BUDGET_BYTES);
    expect(MANIFEST_BUDGET_BYTES).toBeLessThan(INDEXER_CUT_BYTES);
    const j = JSON.parse(body) as { resources: unknown[]; services: unknown[]; parameterLocation?: string };
    expect(j.resources.length).toBe(j.services.length);
    expect(body).toContain("/api/x402/geocode");
    expect(j.parameterLocation).toBe("query");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  }, 60_000);
});
