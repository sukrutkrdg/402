import { describe, it, expect } from "vitest";
import { parseUnits } from "@/lib/near-rpc";

describe("NEAR parseUnits refuses decimals the token does not have", () => {
  it("parses up to the token's decimals", () => {
    expect(parseUnits("1.5", 6)).toBe("1500000");
    expect(parseUnits("1.123456", 6)).toBe("1123456");
    expect(parseUnits("1.1234560000", 6)).toBe("1123456"); // trailing zeros are fine
  });
  it("refuses more decimals instead of truncating", () => {
    expect(parseUnits("1.1234567", 6)).toBeNull();
    expect(parseUnits("0.0000001", 6)).toBeNull();
  });
});
