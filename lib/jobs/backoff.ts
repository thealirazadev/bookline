/** Exponential backoff for a background job's failed attempts. */
export interface BackoffPolicy {
  /** Delay after the first failure. */
  baseMs: number;
  /** Ceiling the doubling stops at. */
  maxMs: number;
}

/**
 * Delay before the next attempt after `failures` consecutive failures:
 * baseMs, then doubling per failure, capped at maxMs. Fewer than one failure
 * is treated as one, and the exponent is clamped so a runaway counter can
 * never overflow to Infinity.
 */
export function backoffDelayMs(
  failures: number,
  { baseMs, maxMs }: BackoffPolicy,
): number {
  const exponent = Math.max(0, failures - 1);
  return Math.min(baseMs * 2 ** Math.min(exponent, 30), maxMs);
}
