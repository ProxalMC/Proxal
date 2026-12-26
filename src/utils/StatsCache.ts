/** Below this many entries the expired ones are not worth looking for. */
const PRUNE_AT = 500;

interface Entry<T> {
  value: T;
  expiresAt: number;
}

/**
 * TTL cache that also collapses concurrent lookups for the same key, so a
 * lobby where eight names appear at once still makes eight requests, not forty.
 */
export class StatsCache<T> {
  private entries: Map<string, Entry<T>> = new Map();
  private inFlight: Map<string, Promise<T>> = new Map();
  private pruneAt = PRUNE_AT;
  private getTtlMs: () => number;
  private now: () => number;

  constructor(getTtlMs: () => number, now: () => number = Date.now) {
    this.getTtlMs = getTtlMs;
    this.now = now;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    return entry.expiresAt > this.now() ? entry.value : undefined;
  }

  /** Like get(), but takes a value that expired up to `graceMs` ago as well. */
  getStale(key: string, graceMs: number): T | undefined {
    const entry = this.entries.get(key);
    return entry && entry.expiresAt + graceMs > this.now() ? entry.value : undefined;
  }

  set(key: string, value: T, ttlMs?: number): void {
    if (this.entries.size >= this.pruneAt) this.prune();
    this.entries.set(key, { value, expiresAt: this.now() + (ttlMs ?? this.getTtlMs()) });
  }

  /**
   * Cached value, an already-running fetch, or a fresh one — in that order.
   * `ttlFor` sees the resolved value, so short-lived results can opt out of the
   * default TTL. Returning undefined from it keeps the default.
   */
  async fetch(key: string, factory: () => Promise<T>, ttlFor?: (value: T) => number | undefined): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;

    const running = this.inFlight.get(key);
    if (running) return running;

    const pending = factory()
      .then((value) => {
        this.set(key, value, ttlFor?.(value));
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, pending);
    return pending;
  }

  /** Most players are met once and never asked about again, so get() alone would keep them all. */
  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    this.pruneAt = Math.max(PRUNE_AT, this.entries.size * 2);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}
