import { describe, expect, it } from "vitest";
import { LoginThrottle, throttleKey } from "@/lib/login-throttle";

const OPTIONS = { maxFailures: 3, windowMs: 60_000, maxKeys: 100 };

describe("LoginThrottle", () => {
  it("blocks a key once it reaches the failure limit", () => {
    const throttle = new LoginThrottle(OPTIONS);
    throttle.recordFailure("a", 0);
    throttle.recordFailure("a", 1_000);
    expect(throttle.isBlocked("a", 2_000)).toBe(false);
    throttle.recordFailure("a", 2_000);
    expect(throttle.isBlocked("a", 3_000)).toBe(true);
    expect(throttle.isBlocked("b", 3_000)).toBe(false);
  });

  it("unblocks when the window from the first failure has passed", () => {
    const throttle = new LoginThrottle(OPTIONS);
    for (let i = 0; i < 3; i += 1) throttle.recordFailure("a", i);
    expect(throttle.isBlocked("a", 59_999)).toBe(true);
    expect(throttle.isBlocked("a", 60_000)).toBe(false);
    // A failure after expiry starts a fresh window at one.
    throttle.recordFailure("a", 60_000);
    expect(throttle.isBlocked("a", 60_001)).toBe(false);
  });

  it("forgets a key on reset", () => {
    const throttle = new LoginThrottle(OPTIONS);
    for (let i = 0; i < 3; i += 1) throttle.recordFailure("a", i);
    throttle.reset("a");
    expect(throttle.isBlocked("a", 10)).toBe(false);
  });

  it("keeps memory bounded under a spray of distinct keys", () => {
    const throttle = new LoginThrottle({ ...OPTIONS, maxKeys: 10 });
    for (let i = 0; i < 1_000; i += 1) throttle.recordFailure(`k${i}`, i);
    expect(throttle.size).toBeLessThanOrEqual(10);
  });

  it("prunes expired windows before evicting live ones", () => {
    const throttle = new LoginThrottle({ ...OPTIONS, maxKeys: 2 });
    throttle.recordFailure("old", 0);
    for (let i = 0; i < 3; i += 1) throttle.recordFailure("live", 70_000 + i);
    throttle.recordFailure("new", 70_010);
    expect(throttle.isBlocked("live", 70_020)).toBe(true);
    expect(throttle.size).toBe(2);
  });

  it("normalizes case and surrounding whitespace in the key", () => {
    expect(throttleKey("  Host@Example.COM ")).toBe("host@example.com");
  });
});
