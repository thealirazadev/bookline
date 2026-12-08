import { normalizeEmail } from "@/lib/validation/common";

// In-memory limiter for failed host sign-ins. The app already assumes one
// long-running server process (see the reminder loop), so per-process state is
// enough; a multi-instance deploy would need a shared store.

export interface LoginThrottleOptions {
  /** Failures allowed inside one window before sign-in is refused. */
  maxFailures: number;
  /** Length of the window, counted from the first failure, in ms. */
  windowMs: number;
  /** Upper bound on tracked keys, so a spray of distinct emails stays bounded. */
  maxKeys: number;
}

interface Entry {
  failures: number;
  windowStart: number;
}

export const DEFAULT_LOGIN_THROTTLE: LoginThrottleOptions = {
  maxFailures: 5,
  windowMs: 15 * 60_000,
  maxKeys: 10_000,
};

export class LoginThrottle {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly options: LoginThrottleOptions = DEFAULT_LOGIN_THROTTLE,
  ) {}

  private live(key: string, now: number): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (now - entry.windowStart >= this.options.windowMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /** True while `key` has used up its failures for the current window. */
  isBlocked(key: string, now: number = Date.now()): boolean {
    const entry = this.live(key, now);
    return entry !== undefined && entry.failures >= this.options.maxFailures;
  }

  recordFailure(key: string, now: number = Date.now()): void {
    const entry = this.live(key, now);
    if (entry) {
      entry.failures += 1;
      return;
    }
    if (this.entries.size >= this.options.maxKeys) this.prune(now);
    if (this.entries.size >= this.options.maxKeys) {
      // Still full of live windows: drop the oldest (Map keeps insertion order).
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { failures: 1, windowStart: now });
  }

  /** Forget a key after a successful sign-in. */
  reset(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.windowStart >= this.options.windowMs) {
        this.entries.delete(key);
      }
    }
  }
}

/** Normalize the submitted email so case and whitespace do not split counts. */
export function throttleKey(email: string): string {
  return normalizeEmail(email);
}

export const loginThrottle = new LoginThrottle();
