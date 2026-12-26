import { SeraphList } from './types';
import { RateLimitPause } from '../../src/sdk';
import { BlacklistError, JsonHttpClient, httpFailure } from './Http';

const HOST = 'https://api.seraph.si';

/** The lists Seraph reports on, worst first. */
export const SERAPH_LISTS: readonly SeraphList[] = ['blacklist', 'bot', 'annoylist'];

export interface SeraphTag {
  list: SeraphList;
  reportType: string;
  verified: boolean;
  reason: string | null;
  tagger: string | null;
  addedAt: number | null;
}

interface SeraphListData {
  tagged?: boolean;
  tooltip?: string;
  timestamp?: number;
  report_type?: string;
  verified?: boolean;
}

// Seraph packs reason, an optional "(Upgraded)" marker and the tagger into one
// tooltip string: "Blacklist: closet cheating (3 months ago by hexze)".
const TOOLTIP_PATTERN =
  /^(?:[^:]+:\s*)?(.*?)\s*(?:\(\s*Upgraded\s*\)\s*)?(?:\(\s*\d+\s*\w+\s*ago\s*by\s*([^\s)]+)\s*\))?\s*$/i;

function titleCase(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

/** Splits a tooltip into its reason and, when present, who added it. */
export function parseTooltip(tooltip: string | undefined): { reason: string | null; tagger: string | null } {
  if (!tooltip) return { reason: null, tagger: null };
  const match = TOOLTIP_PATTERN.exec(tooltip);
  if (!match) return { reason: tooltip, tagger: null };
  const reason = match[1].trim();
  return {
    reason: reason.length > 0 ? reason : null,
    tagger: match[2] ? titleCase(match[2]) : null,
  };
}

/** Turns one `/{uuid}/blacklist` payload into a tag per list the player is on. */
export function parseSeraphPayload(body: unknown): SeraphTag[] {
  const data = (body as { data?: Record<string, unknown> } | null)?.data ?? {};
  const out: SeraphTag[] = [];

  for (const list of SERAPH_LISTS) {
    const listData = data[list] as SeraphListData | undefined;
    if (!listData || listData.tagged !== true) continue;

    const { reason, tagger } = parseTooltip(listData.tooltip);
    out.push({
      list,
      reportType: listData.report_type ?? 'Unknown',
      verified: listData.verified === true,
      reason,
      tagger,
      addedAt: typeof listData.timestamp === 'number' ? listData.timestamp : null,
    });
  }
  return out;
}

export class SeraphApi {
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

  /** Seraph has no batch endpoint, so this is one request per player. */
  async lookup(uuid: string): Promise<SeraphTag[]> {
    if (!this.pause.tryTake()) throw httpFailure('seraph', 429, 'rate limited');
    return this.fetchTags(uuid);
  }

  private async fetchTags(uuid: string): Promise<SeraphTag[]> {
    const key = this.getKey().trim();
    if (!key) throw new BlacklistError('seraph', 'no-key', 'No Seraph API key configured');

    const res = await this.http.request({
      method: 'GET',
      url: `${HOST}/${uuid.replace(/-/g, '')}/blacklist`,
      headers: { 'seraph-api-key': key },
    });
    this.pause.note(res);
    // An unknown player is a miss, not a failure.
    if (res.status === 404) return [];
    if (res.status !== 200) {
      throw httpFailure('seraph', res.status, (res.body as { message?: unknown } | null)?.message);
    }
    return parseSeraphPayload(res.body);
  }

  /** jjup is Seraph's own documented test account. */
  async validateKey(): Promise<true> {
    await this.fetchTags('84768647f7f94718b83bdc7200e5c5b3');
    return true;
  }
}
