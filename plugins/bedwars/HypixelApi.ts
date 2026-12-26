import { BedwarsStats, HypixelErrorKind } from './types';
import { RateLimitPause } from '../../src/sdk';
import { HttpClient } from '../_lib/http';

export class HypixelError extends Error {
  readonly kind: HypixelErrorKind;

  constructor(kind: HypixelErrorKind, message: string) {
    super(message);
    this.name = 'HypixelError';
    this.kind = kind;
  }
}

const HYPIXEL_PLAYER = 'https://api.hypixel.net/v2/player?uuid=';

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Hypixel ratios: a zero denominator reports the numerator rather than Infinity. */
export function ratio(numerator: number, denominator: number): number {
  if (denominator === 0) return numerator;
  return Math.round((numerator / denominator) * 100) / 100;
}

export function parsePlayer(uuid: string, player: Record<string, unknown>): BedwarsStats {
  const achievements = (player['achievements'] as Record<string, unknown> | undefined) ?? {};
  const stats = (player['stats'] as Record<string, unknown> | undefined) ?? {};
  const bw = (stats['Bedwars'] as Record<string, unknown> | undefined) ?? {};

  const finalKills = num(bw['final_kills_bedwars']);
  const finalDeaths = num(bw['final_deaths_bedwars']);
  const wins = num(bw['wins_bedwars']);
  const losses = num(bw['losses_bedwars']);
  const bedsBroken = num(bw['beds_broken_bedwars']);
  const bedsLost = num(bw['beds_lost_bedwars']);
  const kills = num(bw['kills_bedwars']);
  const deaths = num(bw['deaths_bedwars']);
  const rawStreak = bw['winstreak'];

  return {
    nicked: false,
    uuid,
    username: (player['displayname'] as string | undefined) ?? uuid,
    stars: num(achievements['bedwars_level']),
    finalKills,
    finalDeaths,
    fkdr: ratio(finalKills, finalDeaths),
    wins,
    losses,
    wlr: ratio(wins, losses),
    bedsBroken,
    bedsLost,
    bblr: ratio(bedsBroken, bedsLost),
    kills,
    deaths,
    kdr: ratio(kills, deaths),
    winstreak: typeof rawStreak === 'number' ? rawStreak : null,
  };
}

export class HypixelApi {
  private http: HttpClient;
  private getKey: () => string;
  private pause = new RateLimitPause();

  constructor(http: HttpClient, getKey: () => string) {
    this.http = http;
    this.getKey = getKey;
  }

  /** Returns null when Hypixel has never seen the account. */
  async fetchStats(uuid: string): Promise<BedwarsStats | null> {
    const player = await this.fetchPlayer(uuid);
    return player && parsePlayer(uuid, player);
  }

  /** All that Hypixel says about an account. Null like above. */
  async fetchPlayer(uuid: string): Promise<Record<string, unknown> | null> {
    const key = this.getKey();
    if (!key) throw new HypixelError('no-key', 'No Hypixel API key configured');

    if (!this.pause.tryTake()) throw new HypixelError('rate-limited', 'Hypixel rate limit hit');
    const res = await this.http.get(HYPIXEL_PLAYER + uuid, { 'API-Key': key }).catch((err: Error) => {
      throw new HypixelError('network', err.message);
    });
    this.pause.note(res);
    if (res.status === 403) throw new HypixelError('bad-key', 'Hypixel rejected the API key');
    if (res.status === 429) throw new HypixelError('rate-limited', 'Hypixel rate limit hit');
    if (res.status !== 200) throw new HypixelError('network', `Hypixel returned ${res.status}`);

    const body = res.body as Record<string, unknown> | null;
    if (!body || body['success'] !== true) {
      throw new HypixelError('network', String(body?.['cause'] ?? 'Malformed Hypixel response'));
    }
    const player = body['player'];
    if (!player || typeof player !== 'object') return null;

    return player as Record<string, unknown>;
  }
}
