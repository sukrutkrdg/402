import { describe, it, expect } from "vitest";
import { isNewYearSeason } from "@/lib/new-year";

describe("the New Year look", () => {
  it("is on through 3 January Istanbul time and off right after", () => {
    expect(isNewYearSeason(Date.parse("2026-12-29T12:00:00+03:00"))).toBe(true);
    expect(isNewYearSeason(Date.parse("2027-01-03T23:59:59+03:00"))).toBe(true);
    expect(isNewYearSeason(Date.parse("2027-01-04T00:00:00+03:00"))).toBe(false);
    expect(isNewYearSeason(Date.parse("2027-12-31T12:00:00+03:00"))).toBe(false);
  });
});
