import { describe, expect, it } from "vitest";
import { backoffDelayMs } from "@/lib/jobs/backoff";

const policy = { baseMs: 60_000, maxMs: 30 * 60_000 };

describe("backoffDelayMs", () => {
  it("starts at the base delay and doubles per failure up to the cap", () => {
    const minutes = [1, 2, 3, 4, 5, 6, 7].map(
      (failures) => backoffDelayMs(failures, policy) / 60_000,
    );
    expect(minutes).toEqual([1, 2, 4, 8, 16, 30, 30]);
  });

  it("treats zero or negative failures as the first", () => {
    expect(backoffDelayMs(0, policy)).toBe(60_000);
    expect(backoffDelayMs(-3, policy)).toBe(60_000);
  });

  it("stays finite for a runaway failure count", () => {
    const delay = backoffDelayMs(10_000, { baseMs: 1, maxMs: Infinity });
    expect(Number.isFinite(delay)).toBe(true);
    expect(delay).toBe(2 ** 30);
  });
});
