// Slows down password guessing: after `maxFailures` wrong passwords from
// one client within `windowMs`, that client is refused until the window has
// passed. The counts live in this server instance's memory only. On Vercel
// every function instance has its own counts and they are gone when the
// instance stops, so this is a speed bump, not a guarantee; the real
// protection is a long password.
export class LoginLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;

  constructor({ maxFailures = 5, windowMs = 15 * 60 * 1000, maxEntries = 10_000 } = {}) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.maxEntries = maxEntries;
  }

  // Seconds to wait, or 0 when the client may try.
  retryAfter(key: string, now = Date.now()): number {
    const entry = this.failures.get(key);
    if (!entry || entry.resetAt <= now) {
      return 0;
    }
    return entry.count >= this.maxFailures ? Math.ceil((entry.resetAt - now) / 1000) : 0;
  }

  recordFailure(key: string, now = Date.now()): void {
    const entry = this.failures.get(key);
    if (!entry || entry.resetAt <= now) {
      if (this.failures.size >= this.maxEntries) {
        this.prune(now);
      }
      this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    entry.count++;
  }

  reset(key: string): void {
    this.failures.delete(key);
  }

  private prune(now: number): void {
    for (const [key, entry] of this.failures) {
      if (entry.resetAt <= now) {
        this.failures.delete(key);
      }
    }
    if (this.failures.size >= this.maxEntries) {
      this.failures.delete(this.failures.keys().next().value!);
    }
  }
}

// The client's address as Vercel's proxy reports it (the first entry of
// X-Forwarded-For). Locally there is no proxy and all requests share one key.
export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "local";
}
