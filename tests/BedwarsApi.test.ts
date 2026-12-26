import { describe, it, expect, vi } from 'vitest';
import type { HttpClient } from '../plugins/_lib/http';
import { HypixelApi, HypixelError, parsePlayer, ratio } from '../plugins/bedwars/HypixelApi';
import { Mojang } from '../src/core/Mojang';
import type { JsonResult } from '../src/utils/http';
import { StatsCache } from '../src/utils/StatsCache';
import { StatsService } from '../plugins/bedwars/StatsService';
import { PlayerStats } from '../plugins/bedwars/types';

const UUID = '069a79f444e94726a5befca90e38aaf5';

/** A trimmed copy of a real /v2/player payload. */
const PLAYER_BODY = {
  success: true,
  player: {
    displayname: 'Notch',
    achievements: { bedwars_level: 312 },
    stats: {
      Bedwars: {
        final_kills_bedwars: 4000,
        final_deaths_bedwars: 800,
        wins_bedwars: 900,
        losses_bedwars: 300,
        beds_broken_bedwars: 1500,
        beds_lost_bedwars: 500,
        kills_bedwars: 7000,
        deaths_bedwars: 3500,
        winstreak: 12,
      },
    },
  },
};

class FakeHttp implements HttpClient {
  responses: Map<string, JsonResult> = new Map();
  calls: string[] = [];

  on(match: string, response: JsonResult): this {
    this.responses.set(match, response);
    return this;
  }

  async get(url: string): Promise<JsonResult> {
    this.calls.push(url);
    for (const [match, response] of this.responses) {
      if (url.includes(match)) return response;
    }
    return { status: 404, body: null };
  }
}

function makeService(http: FakeHttp, tabUuid?: string) {
  const api = new HypixelApi(http, () => 'test-key');
  return new StatsService({
    api,
    cache: new StatsCache<PlayerStats>(() => 60_000),
    resolveUuid: async name => tabUuid ?? new Mojang(url => http.get(url)).uuid(name),
  });
}

describe('ratio', () => {
  it('rounds to two decimals', () => {
    expect(ratio(10, 3)).toBe(3.33);
  });

  it('reports the numerator instead of Infinity when the denominator is zero', () => {
    expect(ratio(7, 0)).toBe(7);
    expect(ratio(0, 0)).toBe(0);
  });
});

describe('parsePlayer', () => {
  it('maps a Hypixel payload onto BedwarsStats', () => {
    const stats = parsePlayer(UUID, PLAYER_BODY.player);
    expect(stats.nicked).toBe(false);
    expect(stats.stars).toBe(312);
    expect(stats.fkdr).toBe(5);
    expect(stats.wlr).toBe(3);
    expect(stats.bblr).toBe(3);
    expect(stats.kdr).toBe(2);
    expect(stats.winstreak).toBe(12);
  });

  it('defaults every missing counter to zero and a hidden streak to null', () => {
    const stats = parsePlayer(UUID, { displayname: 'Fresh' });
    expect(stats.stars).toBe(0);
    expect(stats.finalKills).toBe(0);
    expect(stats.fkdr).toBe(0);
    expect(stats.winstreak).toBeNull();
  });
});

describe('HypixelApi', () => {
  it('throws no-key before making a request when no key is set', async () => {
    const http = new FakeHttp();
    const api = new HypixelApi(http, () => '');
    await expect(api.fetchStats(UUID)).rejects.toMatchObject({ kind: 'no-key' });
    expect(http.calls).toHaveLength(0);
  });

  it('throws bad-key on 403 and rate-limited on 429', async () => {
    const forbidden = new HypixelApi(new FakeHttp().on('hypixel', { status: 403, body: null }), () => 'k');
    await expect(forbidden.fetchStats(UUID)).rejects.toMatchObject({ kind: 'bad-key' });

    const limited = new HypixelApi(new FakeHttp().on('hypixel', { status: 429, body: null }), () => 'k');
    await expect(limited.fetchStats(UUID)).rejects.toMatchObject({ kind: 'rate-limited' });
  });

  it('returns null when Hypixel has no player record', async () => {
    const http = new FakeHttp().on('hypixel', { status: 200, body: { success: true, player: null } });
    const api = new HypixelApi(http, () => 'k');
    expect(await api.fetchStats(UUID)).toBeNull();
  });

  it('sends the key as an API-Key header', async () => {
    const http = new FakeHttp().on('hypixel', { status: 200, body: PLAYER_BODY });
    const spy = vi.spyOn(http, 'get');
    const api = new HypixelApi(http, () => 'secret');
    await api.fetchStats(UUID);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining(UUID), { 'API-Key': 'secret' });
  });

  it('surfaces a HypixelError instance, not a bare Error', async () => {
    const api = new HypixelApi(new FakeHttp().on('hypixel', { status: 500, body: null }), () => 'k');
    await expect(api.fetchStats(UUID)).rejects.toBeInstanceOf(HypixelError);
  });
});

describe('StatsService', () => {
  it('resolves a name through Mojang and Hypixel', async () => {
    const http = new FakeHttp()
      .on('api.mojang.com', { status: 200, body: { id: UUID, name: 'Notch' } })
      .on('hypixel', { status: 200, body: PLAYER_BODY });

    const stats = await makeService(http).lookup('Notch');
    expect(stats.nicked).toBe(false);
    expect(stats.username).toBe('Notch');
  });

  it('skips the Mojang call when the tab list already knows the uuid', async () => {
    const http = new FakeHttp().on('hypixel', { status: 200, body: PLAYER_BODY });
    await makeService(http, UUID).lookup('Notch');
    expect(http.calls.every(url => !url.includes('mojang'))).toBe(true);
  });

  it('reports an unresolvable name as nicked rather than throwing', async () => {
    const http = new FakeHttp().on('api.mojang.com', { status: 404, body: null });
    const stats = await makeService(http).lookup('TotallyANick');
    expect(stats).toEqual({ nicked: true, username: 'TotallyANick' });
  });

  it('serves a repeat lookup from cache instead of re-requesting', async () => {
    const http = new FakeHttp()
      .on('api.mojang.com', { status: 200, body: { id: UUID, name: 'Notch' } })
      .on('hypixel', { status: 200, body: PLAYER_BODY });
    const service = makeService(http);

    await service.lookup('Notch');
    const callsAfterFirst = http.calls.length;
    await service.lookup('notch');
    expect(http.calls).toHaveLength(callsAfterFirst);
  });

  it('collapses concurrent lookups of the same name into one request', async () => {
    const http = new FakeHttp()
      .on('api.mojang.com', { status: 200, body: { id: UUID, name: 'Notch' } })
      .on('hypixel', { status: 200, body: PLAYER_BODY });
    const service = makeService(http);

    await Promise.all([service.lookup('Notch'), service.lookup('Notch'), service.lookup('Notch')]);
    expect(http.calls.filter(u => u.includes('hypixel'))).toHaveLength(1);
  });

  it('keeps successful lookups when a sibling lookup fails', async () => {
    const http = new FakeHttp()
      .on('Notch', { status: 200, body: { id: UUID, name: 'Notch' } })
      .on('hypixel', { status: 200, body: PLAYER_BODY });
    // "Broken" resolves to nothing, so it lands in the map as a nick.
    const result = await makeService(http).lookupMany(['Notch', 'Broken']);
    expect(result.get('Notch')?.nicked).toBe(false);
    expect(result.get('Broken')?.nicked).toBe(true);
  });

  it('reports a dropped lookup via onError instead of discarding the reason', async () => {
    const http = new FakeHttp().on('hypixel', { status: 403, body: null });
    const errors: unknown[] = [];
    const service = new StatsService({
      api: new HypixelApi(http, () => 'bad-key'),
      cache: new StatsCache<PlayerStats>(() => 60_000),
      resolveUuid: async () => UUID,
      onError: (err) => errors.push(err),
    });

    const result = await service.lookupMany(['Notch']);
    expect(result.size).toBe(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ kind: 'bad-key' });
  });

  it('does not throw when no onError is given', async () => {
    const http = new FakeHttp().on('hypixel', { status: 403, body: null });
    const service = new StatsService({
      api: new HypixelApi(http, () => 'bad-key'),
      cache: new StatsCache<PlayerStats>(() => 60_000),
      resolveUuid: async () => UUID,
    });
    await expect(service.lookupMany(['Notch'])).resolves.toEqual(new Map());
  });
});

describe('saving requests', () => {
  const online = (): FakeHttp => new FakeHttp()
    .on('api.mojang.com', { status: 200, body: { id: UUID, name: 'Notch' } })
    .on('hypixel', { status: 200, body: PLAYER_BODY });

  it('knows a nick by its uuid, without a request', async () => {
    const http = online();
    const stats = await makeService(http, '069a79f444e91726a5befca90e38aaf5').lookup('SomeNick');
    expect(stats.nicked).toBe(true);
    expect(http.calls).toEqual([]);
  });

  it('refetches old stats, and falls back on them only for a while when that fails', async () => {
    let now = 0;
    const http = online();
    const errors: unknown[] = [];
    const service = new StatsService({
      api: new HypixelApi(http, () => 'test-key'),
      cache: new StatsCache<PlayerStats>(() => 1000, () => now),
      resolveUuid: async () => UUID,
      onError: err => errors.push(err),
    });
    await service.lookup('Notch');
    now = 999;
    await service.lookup('Notch');
    expect(http.calls).toHaveLength(1);

    now = 1001;
    await service.lookup('Notch');
    expect(http.calls).toHaveLength(2);

    now = 5000;
    http.on('hypixel', { status: 500, body: null });
    expect((await service.lookup('Notch')).nicked).toBe(false);
    expect(errors).toHaveLength(1);

    now = 24 * 3_600_000;
    await expect(service.lookup('Notch')).rejects.toThrow();
  });
});

describe('StatsCache', () => {
  it('expires entries once the TTL passes', () => {
    let now = 0;
    const cache = new StatsCache<string>(() => 1000, () => now);
    cache.set('a', 'value');
    expect(cache.get('a')).toBe('value');
    now = 1001;
    expect(cache.get('a')).toBeUndefined();
  });

  it('honours a per-value TTL override', async () => {
    let now = 0;
    const cache = new StatsCache<string>(() => 100_000, () => now);
    await cache.fetch('a', async () => 'short', () => 500);
    now = 501;
    expect(cache.get('a')).toBeUndefined();
  });

  it('drops the in-flight entry when the factory rejects, so the next call retries', async () => {
    const cache = new StatsCache<string>(() => 1000);
    await expect(cache.fetch('a', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await cache.fetch('a', async () => 'ok')).toBe('ok');
  });
});

it('StatsCache drops expired players nobody asks about again', () => {
  let now = 0;
  const cache = new StatsCache<number>(() => 1000, () => now);
  for (let i = 0; i < 500; i++) cache.set(`old${i}`, i);
  now = 2000;
  cache.set('new', 1);
  expect(cache.size).toBe(1);
});
