import { RateLimitPause } from '../../src/sdk';
import { BlacklistError, JsonHttpClient, JsonResponse, httpFailure } from './Http';

const HOST = 'https://api.urchin.gg';

/** A tag exactly as the v3 API returns it. */
export interface UrchinTag {
  tag_type: string;
  reason?: string | null;
  added_by_username?: string | null;
  added_on?: number | null;
  expires_at?: number | null;
}

function normalizeUuid(uuid: string): string {
  return uuid.replace(/-/g, '').toLowerCase();
}

function tagsOf(value: unknown): UrchinTag[] {
  return Array.isArray(value) ? (value as UrchinTag[]) : [];
}

/**
 * Read-only client for Urchin's v3 endpoints. Tag writes live in the standalone
 * Urchin plugin; the proxy only ever reads.
 */
export class UrchinApi {
  private http: JsonHttpClient;
  private getKey: () => string;
  private pause = new RateLimitPause();

  constructor(http: JsonHttpClient, getKey: () => string) {
    this.http = http;
    this.getKey = getKey;
  }

  hasKey(): boolean {
    return this.getKey().trim().length > 0;
  }

  /** One request for a whole lobby: UUID → its tags, keyed undashed and lowercase. */
  async batchLookup(uuids: string[]): Promise<Map<string, UrchinTag[]>> {
    const out = new Map<string, UrchinTag[]>();
    if (uuids.length === 0) return out;

    const res = await this.lookup('POST', '/v3/players', { uuids: uuids.map(normalizeUuid) });
    if (res.status !== 200) throw this.failure(res);

    const players = (res.body as { players?: Record<string, unknown> } | null)?.players ?? {};
    for (const [uuid, tags] of Object.entries(players)) {
      out.set(normalizeUuid(uuid), tagsOf(tags));
    }
    return out;
  }

  /** Used for names with no UUID to hand — nicks, or players not in the tab list. */
  async lookupByName(name: string): Promise<UrchinTag[]> {
    const res = await this.lookup('GET', `/v3/player/tags?name=${encodeURIComponent(name)}`);
    // 404 is "no such player", which is a normal answer rather than a fault.
    if (res.status === 404) return [];
    if (res.status !== 200) throw this.failure(res);
    return tagsOf((res.body as { tags?: unknown } | null)?.tags);
  }

  async lookupByUuid(uuid: string): Promise<UrchinTag[]> {
    const res = await this.lookup('GET', `/v3/player/tags?uuid=${encodeURIComponent(normalizeUuid(uuid))}`);
    if (res.status === 404) return [];
    if (res.status !== 200) throw this.failure(res);
    return tagsOf((res.body as { tags?: unknown } | null)?.tags);
  }

  /** Rate limiting still proves the key is good, so it counts as a pass. */
  async validateKey(): Promise<true> {
    const res = await this.send('GET', '/v3/player/tags?name=Notch');
    if (res.status === 200 || res.status === 404 || res.status === 429) return true;
    throw this.failure(res);
  }

  /** send() for everything but the key test, which has to ask to know. */
  private async lookup(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JsonResponse> {
    if (!this.pause.tryTake()) throw httpFailure('urchin', 429, 'rate limited');
    const res = await this.send(method, path, body);
    this.pause.note(res);
    return res;
  }

  private send(method: 'GET' | 'POST', path: string, body?: unknown) {
    const key = this.getKey().trim();
    if (!key) throw new BlacklistError('urchin', 'no-key', 'No Urchin API key configured');
    return this.http.request({
      method,
      url: HOST + path,
      headers: { 'X-API-Key': key },
      body,
    });
  }

  private failure(res: { status: number; body: unknown }): BlacklistError {
    const detail = (res.body as { error?: unknown } | null)?.error;
    return httpFailure('urchin', res.status, detail);
  }
}
