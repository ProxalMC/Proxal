const DEFAULT_MS = 30_000;
const MAX_MS = 300_000;

/** Counts down what an API says is left, and stays away from it after a 429. */
export class RateLimitPause {
  private until = 0;
  private left = Infinity;
  private resetAt = 0;

  /** Call before every request; false means it must not go out. */
  tryTake(): boolean {
    const now = Date.now();
    if (now < this.until) return false;
    if (now >= this.resetAt) this.left = Infinity;
    if (this.left <= 0) return false;
    // Counted here as well, because a whole roster leaves before the first answer.
    this.left--;
    return true;
  }

  /** Call with every response. */
  note(res: { status: number; retryAfterMs?: number; remaining?: number }): void {
    const now = Date.now();
    if (res.status === 429) this.until = now + Math.min(res.retryAfterMs ?? DEFAULT_MS, MAX_MS);
    // Some APIs send a date instead of a wait, which says nothing usable here.
    if (res.remaining === undefined || !res.retryAfterMs || res.retryAfterMs > MAX_MS) return;
    // Answers can overtake each other, so within one window the lowest count holds.
    this.left = now < this.resetAt ? Math.min(this.left, res.remaining) : res.remaining;
    this.resetAt = now + res.retryAfterMs;
  }
}
