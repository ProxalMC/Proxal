import type { StatsCache } from '../../src/sdk';
import type { NameHistoryConfig, NameHistoryEntry } from './types';
import { NameHistoryApi, NameHistoryError } from './NameHistoryApi';
import { formatHistory } from './NameHistoryFormatter';

export interface NameHistoryDeps {
  api: NameHistoryApi;
  cache: StatsCache<NameHistoryEntry[] | null>;
  /** Null for a name no account owns — a nick, usually. */
  resolveUuid(username: string): Promise<string | null>;
  getConfig(): NameHistoryConfig;
  sendChat(lines: string[]): void;
  log?: { error(msg: string): void };
}

/** Backs `/proxal nh <player>`: resolve, fetch, cache, print. */
export class NameHistoryService {
  private deps: NameHistoryDeps;

  constructor(deps: NameHistoryDeps) {
    this.deps = deps;
  }

  /** Cached history for a name, or null when there is nothing to show. */
  async lookup(username: string): Promise<NameHistoryEntry[] | null> {
    const key = username.toLowerCase();
    return this.deps.cache.fetch(key, async () => {
      const uuid = await this.deps.resolveUuid(username);
      if (!uuid) return null;
      return this.deps.api.fetchHistory(uuid);
    });
  }

  async show(username: string): Promise<void> {
    const config = this.deps.getConfig();
    try {
      const history = await this.lookup(username);
      if (!history || history.length === 0) {
        this.deps.sendChat([`§cNo name history for §f${username}§c.`]);
        return;
      }
      this.deps.sendChat(formatHistory(username, history, config.historyAmount));
    } catch (err) {
      this.deps.sendChat([`§cName history lookup failed: §7${describe(err)}`]);
      this.deps.log?.error(`Name history lookup for ${username} failed: ${(err as Error).message}`);
    }
  }

  clearCache(): void {
    this.deps.cache.clear();
  }
}

function describe(err: unknown): string {
  if (err instanceof NameHistoryError) {
    if (err.kind === 'rate-limited') return 'rate limited, try again shortly';
    if (err.kind === 'unavailable') return 'the name history service is unavailable';
  }
  return (err as Error).message;
}
