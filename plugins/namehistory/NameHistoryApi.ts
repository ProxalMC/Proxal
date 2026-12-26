import type { HttpClient } from '../_lib/http';
import type { NameHistoryEntry, NameHistoryErrorKind } from './types';

/**
 * Mojang retired its own name-history endpoint in 2022, so the data comes from
 * uapis.cn — the same third party the standalone namehistory plugin used.
 */
const HISTORY_ENDPOINT = 'https://uapis.cn/api/v1/game/minecraft/historyid?uuid=';

export class NameHistoryError extends Error {
  readonly kind: NameHistoryErrorKind;

  constructor(kind: NameHistoryErrorKind, message: string) {
    super(message);
    this.name = 'NameHistoryError';
    this.kind = kind;
  }
}

function timestampOf(entry: Record<string, unknown>): string | null {
  // The API has shipped this field under more than one name; take whichever is there.
  for (const key of ['changedToAt', 'changed_to_at', 'changedAt', 'time', 'date']) {
    const value = entry[key];
    if (typeof value === 'string' && value.length > 0) return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      return new Date(value).toISOString().slice(0, 10);
    }
  }
  return null;
}

export function parseHistory(body: unknown): NameHistoryEntry[] | null {
  const root = body as Record<string, unknown> | null;
  if (!root) return null;

  const code = root['code'];
  if (typeof code === 'number' && code !== 200) return null;

  const raw = root['history'];
  if (!Array.isArray(raw)) return null;

  const out: NameHistoryEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ name: item, changedToAt: null });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const name = entry['name'];
    if (typeof name !== 'string' || name.length === 0) continue;
    out.push({ name, changedToAt: timestampOf(entry) });
  }
  return out;
}

export class NameHistoryApi {
  private http: HttpClient;

  constructor(http: HttpClient) {
    this.http = http;
  }

  /** Null means the service has no history for that UUID; an empty array cannot happen. */
  async fetchHistory(uuid: string): Promise<NameHistoryEntry[] | null> {
    const res = await this.http.get(HISTORY_ENDPOINT + encodeURIComponent(uuid.replace(/-/g, '')), {
      'User-Agent': 'Proxal-NameHistory/1.0',
    });

    if (res.status === 404) return null;
    if (res.status === 429) throw new NameHistoryError('rate-limited', 'Name history rate limit hit');
    if (res.status !== 200) {
      throw new NameHistoryError('unavailable', `Name history API returned ${res.status}`);
    }

    const parsed = parseHistory(res.body);
    if (parsed === null) return null;
    return parsed.length > 0 ? parsed : null;
  }
}
