import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { challengeDescription, CHALLENGE_DESCRIPTIONS } from "@/lib/challenge-descriptions";
import { mcpToolList } from "@/lib/mcp-tools";
import { visibleServices } from "@/lib/mcp-tools";
import { SERVICES } from "@/lib/services";
import { WHEN_TO_USE, withWhenToUse } from "@/lib/when-to-use";

/**
 * Every service tells an agent when to call it.
 *
 * Coinbase: "Write a natural-language description of what the endpoint does and when
 * to call it." On 2027-01-01 232 of 285 listed services did only the first half.
 */
const SAYS_WHEN =
  /\b(?:use|run|call) (?:(?:it|this) )?(?:before|after|when|while|to|for|as|at|on|if|right|first)\b|\bbefore (?:an?|you|your|the|any|each|every|it|\w+ing)\b|\b(?:one|single) call before\b|\b(?:built |useful |ideal )?for (?:[\w/]+ ){0,3}(?:agents|searchers|treasuries)\b|\bagents \w+ing\b|^(?:call|check) .{0,40}\bbefore\b|\b(?:call|calls|call to make) .{0,40}\bbefore\b/i;

describe("when to use a service", () => {
  it("is said in the text that Coinbase's index copies, for every listed service", () => {
    const silent = visibleServices().filter((s) => !SAYS_WHEN.test(challengeDescription(s))).map((s) => `${s.id}: ${challengeDescription(s)}`);
    expect(silent).toEqual([]);
  });

  it("is said to agents that read the MCP tool list, for every service with a line", () => {
    const tools = new Map(mcpToolList().map((t) => [t.name, t.description]));
    const without = visibleServices().filter((s) => WHEN_TO_USE[s.id] && !tools.get(s.id.replace(/-/g, "_"))?.includes(WHEN_TO_USE[s.id]));
    expect(without.map((s) => s.id)).toEqual([]);
  });

  it("never makes a description longer than the 500 characters Coinbase settles", () => {
    const long = SERVICES.map((s) => ({ id: s.id, n: [...challengeDescription(s)].length })).filter((s) => s.n > 500);
    expect(long).toEqual([]);
  });

  it("names only services that exist, once, in one short sentence", () => {
    const ids = new Set(SERVICES.map((s) => s.id));
    for (const [id, text] of Object.entries(WHEN_TO_USE)) {
      expect(ids.has(id), id).toBe(true);
      expect(Object.hasOwn(CHALLENGE_DESCRIPTIONS, id), `${id} has a short text, its sentence belongs there`).toBe(false);
      expect(text, id).toMatch(/^Use [^.!?]+(?:\.eth[^.!?]*)?\.$/);
      expect(text.length, id).toBeLessThanOrEqual(65);
    }
  });

  it("keeps a closing disclaimer last, and adds the sentence once", () => {
    const text = "Reads a token's age. Not financial advice.";
    const once = withWhenToUse("token-age", text);
    expect(once).toBe("Reads a token's age. Use as the first filter on a token you do not know. Not financial advice.");
    expect(withWhenToUse("token-age", once)).toBe(once);
    expect(withWhenToUse("token-age", "Reads a token's age.")).toBe("Reads a token's age. Use as the first filter on a token you do not know.");
    expect(withWhenToUse("constructor", text)).toBe(text);
  });
});
