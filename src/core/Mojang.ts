import { RateLimitPause } from '../utils/RateLimitPause';
import { StatsCache } from '../utils/StatsCache';
import { fetchJson } from '../utils/http';

const PROFILE = 'https://api.mojang.com/users/profiles/minecraft/';
/** Accounts rarely change their name. A free name may be a nick, or taken any moment. */
const UUID_TTL_MS = 6 * 3_600_000;
const NO_UUID_TTL_MS = 60_000;

export class MojangError extends Error {
  constructor(readonly kind: 'rate-limited' | 'network', message: string) {
    super(message);
    this.name = 'MojangError';
  }
}

/** Names to UUIDs. In the core, so that all plugins share one cache and one rate limit. */
export class Mojang {
  private pause = new RateLimitPause();
  private uuids = new StatsCache<string | null>(() => UUID_TTL_MS);

  constructor(private get: typeof fetchJson = fetchJson) {}

  /** The UUID without dashes, or null when no account has that name (a nick). */
  uuid(username: string): Promise<string | null> {
    return this.uuids.fetch(username.toLowerCase(), () => this.request(username), uuid => (uuid === null ? NO_UUID_TTL_MS : undefined));
  }

  private async request(username: string): Promise<string | null> {
    if (!this.pause.tryTake()) throw new MojangError('rate-limited', 'Mojang rate limit hit');
    const res = await this.get(PROFILE + encodeURIComponent(username)).catch((err: Error) => {
      throw new MojangError('network', err.message);
    });
    this.pause.note(res);
    if (res.status === 404 || res.status === 204) return null;
    if (res.status === 429) throw new MojangError('rate-limited', 'Mojang rate limit hit');
    if (res.status !== 200) throw new MojangError('network', `Mojang returned ${res.status}`);
    const id = (res.body as Record<string, unknown> | null)?.['id'];
    return typeof id === 'string' ? id.replace(/-/g, '') : null;
  }
}
