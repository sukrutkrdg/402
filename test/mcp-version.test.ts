import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** The site told registries 0.3.2 while npm had 0.3.4. mcp/package.json is the number to follow. */
const read = (f: string) => readFileSync(f, "utf8");
const version = JSON.parse(read("mcp/package.json")).version as string;

describe("MCP version", () => {
  it.each([
    "mcp/server.json",
    "mcp/manifest.json",
    "mcp/src/index.mjs",
    "src/app/api/mcp/route.ts",
    "src/app/api/mcp-manifest/route.ts",
    "src/app/api/mcp-server-card/route.ts",
  ])("%s states the package version", (file) => {
    const stated = [...read(file).matchAll(/version"?\s*[:=]\s*"(\d+\.\d+\.\d+)"/gi)].map((m) => m[1]);
    expect(stated.length, file).toBeGreaterThan(0);
    expect(new Set(stated), file).toEqual(new Set([version]));
  });
});
