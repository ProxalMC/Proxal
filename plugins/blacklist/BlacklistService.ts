import { BlacklistEntry, BlacklistTag } from './types';
import { StatsCache } from '../../src/sdk';
import { BlacklistError } from './Http';
import { UrchinApi } from './UrchinApi';
import { SeraphApi } from './SeraphApi';
import { normalizeSeraphTag, normalizeUrchinTag, sortTags } from './Tags';

/** Hypixel gives a nick a UUID that no real account (version 4) has, and neither service knows it. */
const isAccount = (uuid: string | null): uuid is string => uuid?.[12] === '4';

/** Tags from one service while the other is down: worth showing, not worth trusting for long. */
const INCOMPLETE_TTL_MS = 30_000;

export interface BlacklistServiceDeps {
  urchin: UrchinApi;
  seraph: SeraphApi;
  cache: StatsCache<BlacklistEntry>;
  /** Undashed UUID from the tab list, when the player is on the same server. */
  lookupTabUuid(username: string): string | undefined;
  /** Mojang fallback for names the tab list does not hold. Null for a nick. */
  resolveUuid(username: string): Promise<string | null>;
  /** Called once per failing service per batch, so the caller can warn. */
  onError(err: unknown): void;
}

/**
 * Merges Urchin and Seraph into one tag list per player.
 *
 * A lobby is looked up in one pass: Urchin takes every known UUID in a single
 * batch request, Seraph gets one request per player because it has no batch
 * endpoint. Failures of either service are reported and then swallowed — half
 * an answer is still worth showing.
 */
export class BlacklistService {
  private deps: BlacklistServiceDeps;
  /** The batch currently fetching each name, by lowercased name. */
  private inFlight = new Map<string, Promise<Map<string, BlacklistEntry>>>();

  constructor(deps: BlacklistServiceDeps) {
    this.deps = deps;
  }

  hasAnyKey(): boolean {
    return this.deps.urchin.hasKey() || this.deps.seraph.hasKey();
  }

  /** Cached entry only, no request. For paths that must stay synchronous. */
  peek(username: string): BlacklistEntry | undefined {
    return this.deps.cache.get(username.toLowerCase());
  }

  async lookup(username: string): Promise<BlacklistEntry> {
    const results = await this.lookupMany([username]);
    return results.get(username) ?? { username, uuid: null, tags: [] };
  }

  async lookupMany(usernames: string[]): Promise<Map<string, BlacklistEntry>> {
    const out = new Map<string, BlacklistEntry>();
    const wanted: string[] = [];
    const running: Array<Promise<void>> = [];

    const join = (username: string, batch: Promise<Map<string, BlacklistEntry>>): void => {
      running.push(batch.then((entries) => {
        const entry = [...entries.values()].find(e => e.username.toLowerCase() === username.toLowerCase());
        if (entry) out.set(username, entry);
      }));
    };

    for (const username of new Set(usernames)) {
      const cached = this.peek(username);
      const batch = this.inFlight.get(username.toLowerCase());
      if (cached) out.set(username, cached);
      else if (batch) join(username, batch);
      else wanted.push(username);
    }

    if (wanted.length > 0 && this.hasAnyKey()) {
      const batch = this.fetchBatch(wanted);
      // Before anything is awaited: one /who asks for the same names twice, for
      // the ranking and for the alerts, and the second must find the first.
      for (const username of wanted) {
        this.inFlight.set(username.toLowerCase(), batch);
        join(username, batch);
      }
      const done = (): void => { for (const username of wanted) this.inFlight.delete(username.toLowerCase()); };
      batch.then(done, done);
    }
    await Promise.all(running);
    return out;
  }

  private async fetchBatch(wanted: string[]): Promise<Map<string, BlacklistEntry>> {
    const entries = new Map<string, BlacklistEntry>();
    await Promise.all(wanted.map(async (username) => {
      const { uuid, failed } = await this.uuidFor(username);
      entries.set(username, { username, uuid, tags: [] });
      // Without a UUID Seraph cannot be asked at all.
      if (failed && this.deps.seraph.hasKey()) entries.get(username)!.incomplete = true;
    }));

    await Promise.all([
      this.fillUrchin(entries),
      this.fillSeraph(entries),
    ]);

    for (const [username, entry] of entries) {
      entry.tags = sortTags(entry.tags);
      // A failed lookup that found nothing is not cached: it would pass a tagged
      // player off as clean for as long as the entry lives.
      if (!entry.incomplete) this.deps.cache.set(username.toLowerCase(), entry);
      else if (entry.tags.length > 0) this.deps.cache.set(username.toLowerCase(), entry, INCOMPLETE_TTL_MS);
    }
    return entries;
  }

  clearCache(): void {
    this.deps.cache.clear();
  }

  private async uuidFor(username: string): Promise<{ uuid: string | null; failed?: boolean }> {
    const known = this.deps.lookupTabUuid(username);
    if (known) return { uuid: known.replace(/-/g, '').toLowerCase() };
    try {
      const resolved = await this.deps.resolveUuid(username);
      return { uuid: resolved ? resolved.replace(/-/g, '').toLowerCase() : null };
    } catch {
      // A Mojang hiccup only costs us the UUID; the name path still works.
      return { uuid: null, failed: true };
    }
  }

  private async fillUrchin(entries: Map<string, BlacklistEntry>): Promise<void> {
    if (!this.deps.urchin.hasKey()) return;

    const byUuid = new Map<string, BlacklistEntry>();
    const byName: BlacklistEntry[] = [];
    for (const entry of entries.values()) {
      // Urchin refuses the whole batch over a single nick in it.
      if (isAccount(entry.uuid)) byUuid.set(entry.uuid, entry);
      else if (!entry.uuid) byName.push(entry);
    }

    const jobs: Array<Promise<void>> = [];
    if (byUuid.size > 0) {
      jobs.push(this.guard('urchin', [...byUuid.values()], async () => {
        const tags = await this.deps.urchin.batchLookup([...byUuid.keys()]);
        for (const [uuid, entry] of byUuid) {
          for (const tag of tags.get(uuid) ?? []) entry.tags.push(normalizeUrchinTag(tag));
        }
      }));
    }
    for (const entry of byName) {
      jobs.push(this.guard('urchin', [entry], async () => {
        const tags = await this.deps.urchin.lookupByName(entry.username);
        for (const tag of tags) entry.tags.push(normalizeUrchinTag(tag));
      }));
    }
    await Promise.all(jobs);
  }

  private async fillSeraph(entries: Map<string, BlacklistEntry>): Promise<void> {
    if (!this.deps.seraph.hasKey()) return;

    await Promise.all([...entries.values()].map(entry => this.guard('seraph', [entry], async () => {
      // Seraph is UUID-only, so a name it cannot resolve is simply skipped, as is a nick.
      if (!isAccount(entry.uuid)) return;
      const tags = await this.deps.seraph.lookup(entry.uuid);
      for (const tag of tags) entry.tags.push(normalizeSeraphTag(tag));
    })));
  }

  /** Runs one service's work for some entries. A failure is reported and marked on them, not thrown. */
  private async guard(service: string, entries: BlacklistEntry[], work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      for (const entry of entries) entry.incomplete = true;
      this.deps.onError(err instanceof BlacklistError
        ? err
        : new Error(`[${service}] ${(err as Error).message}`));
    }
  }
}

/** True when a merged entry is worth alerting about. */
export function isTagged(entry: BlacklistEntry | undefined): entry is BlacklistEntry {
  return !!entry && entry.tags.length > 0;
}

/** Tags that justify pinging the party: real threats, not soft cautions. */
export function partyWorthy(tags: BlacklistTag[]): BlacklistTag[] {
  return tags.filter(tag => tag.priority === 1);
}
