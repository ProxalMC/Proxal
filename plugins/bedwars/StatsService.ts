import { PlayerStats } from './types';
import { HypixelApi } from './HypixelApi';
import { StatsCache } from '../../src/sdk';

/** Nicks are cheap to re-check and change often, so they expire much faster than real stats. */
const NICK_TTL_MS = 60_000;

/** How long expired stats may still stand in when fresh ones cannot be had. */
const STALE_GRACE_MS = 6 * 3_600_000;

export interface StatsServiceDeps {
  api: HypixelApi;
  cache: StatsCache<PlayerStats>;
  /** Undashed, from the tab list or from Mojang. Null when no account has the name. */
  resolveUuid(username: string): Promise<string | null>;
  /**
   * Called for every lookup inside lookupMany that failed (bad key, rate
   * limit, network). Without this, a failed batch reports itself as "no data
   * at all" with the reason discarded — the caller could never learn why.
   */
  onError?(err: unknown): void;
}

export class StatsService {
  private api: HypixelApi;
  private cache: StatsCache<PlayerStats>;
  private resolveUuid: (username: string) => Promise<string | null>;
  private onError: (err: unknown) => void;

  constructor(deps: StatsServiceDeps) {
    this.api = deps.api;
    this.cache = deps.cache;
    this.resolveUuid = deps.resolveUuid;
    this.onError = deps.onError ?? (() => undefined);
  }

  /** Throws HypixelError for key/rate-limit/network problems; nicks come back as data. */
  async lookup(username: string): Promise<PlayerStats> {
    const key = username.toLowerCase();
    try {
      return await this.fetch(key, username);
    } catch (err) {
      const old = this.cache.getStale(key, STALE_GRACE_MS);
      if (!old || old.nicked) throw err;
      this.onError(err);
      return old;
    }
  }

  private fetch(key: string, username: string): Promise<PlayerStats> {
    return this.cache.fetch(key, async () => {
      const uuid = await this.resolveUuid(username);
      // Real accounts have version 4 UUIDs; Hypixel hands nicks another one.
      if (!uuid || uuid[12] !== '4') return { nicked: true, username };

      const stats = await this.api.fetchStats(uuid);
      if (!stats) return { nicked: true, username };
      // Hypixel's displayname keeps the account's real casing; the caller asked
      // about the name it saw in chat, so prefer that one.
      return { ...stats, username };
    }, value => (value.nicked ? NICK_TTL_MS : undefined));
  }

  /** Cached stats only, no request. For paths that must stay synchronous. */
  peek(username: string): PlayerStats | undefined {
    return this.cache.get(username.toLowerCase());
  }

  /**
   * Resolves many names. A single player's failure does not fail the batch —
   * it is dropped from the result and reported via onError so the reason is
   * not lost, just kept out of the caller's control flow. `onResult` gets each
   * player as they arrive, without waiting for the slowest one.
   */
  async lookupMany(
    usernames: string[],
    onResult?: (username: string, stats: PlayerStats) => void,
  ): Promise<Map<string, PlayerStats>> {
    const out = new Map<string, PlayerStats>();
    const results = await Promise.allSettled(usernames.map(async (n) => {
      const stats = await this.lookup(n);
      onResult?.(n, stats);
      return stats;
    }));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        out.set(usernames[i], result.value);
      } else {
        this.onError(result.reason);
      }
    });
    return out;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
