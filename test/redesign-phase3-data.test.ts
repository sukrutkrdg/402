import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

function source(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const pages = [
  "src/app/radar/page.tsx",
  "src/app/scout/page.tsx",
  "src/app/stocks/page.tsx",
  "src/app/leaderboard/page.tsx",
  "src/app/status/page.tsx",
];

const emoji = /[🤖🟦⚡🛡️🧪📋⏳✓💸🚨🛰️Ⓝ📊🔎🏆📈]/u;

describe("Phase 3 data pages", () => {
  it("uses the shared page hero and token classes", () => {
    for (const path of pages) {
      const text = source(path);
      expect(text, path).toContain("PageHero");
      expect(text, path).not.toMatch(emoji);
    }
    for (const path of [
      "src/components/RadarClient.tsx",
      "src/app/terminal/TerminalClient.tsx",
      "src/components/Dashboard.tsx",
    ]) {
      const text = source(path);
      expect(text, path).toContain("page-");
      expect(text, path).not.toMatch(emoji);
    }
    expect(source("src/components/Dashboard.tsx")).toContain("PageHero");
    expect(source("src/app/terminal/TerminalClient.tsx")).toContain("PageHero");
  });

  it("uses service icons instead of catalog emoji on leaderboard rows", () => {
    const page = source("src/app/leaderboard/page.tsx");
    expect(page).toContain("ServiceIcon");
    expect(page).not.toContain("svc?.icon");
  });

  it("shares radar method copy and keeps stable table structure", () => {
    const client = source("src/components/RadarClient.tsx");
    const route = source("src/app/api/radar/route.ts");
    expect(client).toContain("RADAR_METHOD");
    expect(route).toContain("RADAR_METHOD");
    expect(client).toContain("watchlist.map");
    expect(client).toContain("radar-spreads");
  });

  it("keeps terminal commands local to the real endpoint flow", () => {
    const terminal = source("src/app/terminal/TerminalClient.tsx");
    expect(terminal).toContain("/api/x402/");
    expect(terminal).toContain("/api/workflows/run");
    expect(terminal).toContain("page-input");
  });
});