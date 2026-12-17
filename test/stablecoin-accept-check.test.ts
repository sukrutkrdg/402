import { describe, it, expect } from "vitest";
import { acceptDecision } from "@/lib/stablecoin-accept-check";

const c = (status: "pass" | "fail" | "warn" | "unknown") => ({ check: "x", status, detail: "" });

describe("stablecoin-accept-check decision", () => {
  it("ACCEPT only when every check passes", () => {
    expect(acceptDecision([c("pass"), c("pass")])).toBe("ACCEPT");
  });
  it("any fail rejects, even with other warnings", () => {
    expect(acceptDecision([c("pass"), c("warn"), c("fail")])).toBe("REJECT");
  });
  it("a warning or an unreadable check means REVIEW, never ACCEPT", () => {
    expect(acceptDecision([c("pass"), c("warn")])).toBe("REVIEW");
    expect(acceptDecision([c("pass"), c("unknown")])).toBe("REVIEW");
  });
});
