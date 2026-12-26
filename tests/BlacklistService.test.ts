import { describe, it, expect, beforeEach } from 'vitest';
import { BlacklistService } from '../plugins/blacklist/BlacklistService';
import { StatsCache } from '../src/utils/StatsCache';
import { BlacklistError, JsonHttpClient, JsonRequest, JsonResponse } from '../plugins/blacklist/Http';
import { UrchinApi } from '../plugins/blacklist/UrchinApi';
import { SeraphApi } from '../plugins/blacklist/SeraphApi';
import { BlacklistEntry } from '../plugins/blacklist/types';

const UUID = '069a79f444e94726a5befca90e38aaf5';

class RoutedHttp implements JsonHttpClient {
  calls: JsonRequest[] = [];
  urchin: JsonResponse = { status: 200, body: { players: {} } };
  seraph: JsonResponse = { status: 200, body: { data: {} } };

  async request(req: JsonRequest): Promise<JsonResponse> {
    this.calls.push(req);
    return req.url.includes('urchin') ? this.urchin : this.seraph;
  }
}

let http: RoutedHttp;
let errors: unknown[];
let resolved: string[];
let tabUuids: Map<string, string>;
let service: BlacklistService;
let urchinKey: string;
let seraphKey: string;

function build(): BlacklistService {
  return new BlacklistService({
    urchin: new UrchinApi(http, () => urchinKey),
    seraph: new SeraphApi(http, () => seraphKey),
    cache: new StatsCache<BlacklistEntry>(() => 60_000),
    lookupTabUuid: (username) => tabUuids.get(username.toLowerCase()),
    resolveUuid: async (username) => {
      resolved.push(username);
      return username === 'Nick' ? null : UUID;
    },
    onError: (err) => errors.push(err),
  });
}

beforeEach(() => {
  http = new RoutedHttp();
  errors = [];
  resolved = [];
  tabUuids = new Map([['notch', UUID]]);
  urchinKey = 'urchin-key';
  seraphKey = 'seraph-key';
  service = build();
});

describe('lookupMany', () => {
  it('merges both services into one sorted tag list', async () => {
    http.urchin = { status: 200, body: { players: { [UUID]: [{ tag_type: 'caution', reason: 'toxic' }] } } };
    http.seraph = {
      status: 200,
      body: { data: { blacklist: { tagged: true, report_type: 'cheating_blatant', tooltip: 'killaura' } } },
    };

    const entry = await service.lookup('Notch');

    expect(entry.tags).toHaveLength(2);
    // Priority 1 (the Seraph blacklist hit) leads; the caution trails it.
    expect(entry.tags[0]).toMatchObject({ source: 'seraph', icon: 'BC', reason: 'killaura' });
    expect(entry.tags[1]).toMatchObject({ source: 'urchin', icon: 'C', display: 'Caution' });
  });

  it('takes the uuid from the tab list rather than Mojang', async () => {
    await service.lookup('Notch');
    expect(resolved).toEqual([]);
  });

  it('falls back to Mojang for a name the tab list does not hold', async () => {
    await service.lookup('Stranger');
    expect(resolved).toEqual(['Stranger']);
  });

  it('still asks Urchin by name when there is no uuid at all', async () => {
    http.urchin = { status: 200, body: { tags: [{ tag_type: 'sniper', reason: 'sniped me' }] } };

    const entry = await service.lookup('Nick');

    expect(entry.uuid).toBeNull();
    expect(entry.tags[0]).toMatchObject({ source: 'urchin', icon: 'S' });
    // Seraph is uuid-only, so it is skipped rather than called with nothing.
    expect(http.calls.every(call => !call.url.includes('seraph'))).toBe(true);
  });

  it('keeps one service\'s failure from losing the other\'s tags', async () => {
    http.urchin = { status: 500, body: null };
    http.seraph = {
      status: 200,
      body: { data: { bot: { tagged: true, report_type: 'bot', tooltip: 'bot account' } } },
    };

    const entry = await service.lookup('Notch');

    expect(entry.tags).toHaveLength(1);
    expect(entry.tags[0].source).toBe('seraph');
    expect(errors[0]).toBeInstanceOf(BlacklistError);
  });

  it('serves a second lookup from the cache', async () => {
    await service.lookup('Notch');
    const callsAfterFirst = http.calls.length;

    await service.lookup('Notch');

    expect(http.calls).toHaveLength(callsAfterFirst);
    expect(service.peek('NOTCH')).toBeDefined();
  });

  it('asks nothing when no key is configured', async () => {
    urchinKey = '';
    seraphKey = '';
    service = build();

    const entry = await service.lookup('Notch');

    expect(entry.tags).toEqual([]);
    expect(http.calls).toHaveLength(0);
    expect(service.hasAnyKey()).toBe(false);
  });

  it('batches a whole lobby into a single Urchin request', async () => {
    tabUuids = new Map([['a', UUID], ['b', '11111111111141111111111111111111']]);
    seraphKey = '';
    service = build();

    await service.lookupMany(['A', 'B']);

    const urchinCalls = http.calls.filter(call => call.url.includes('urchin'));
    expect(urchinCalls).toHaveLength(1);
    expect(urchinCalls[0].body).toEqual({ uuids: [UUID, '11111111111141111111111111111111'] });
  });

  it('clears cached entries on demand', async () => {
    await service.lookup('Notch');
    service.clearCache();
    expect(service.peek('Notch')).toBeUndefined();
  });
});

describe('failed lookups', () => {
  const tagged = { status: 200, body: { data: { blacklist: { tagged: true, report_type: 'x' } } } };

  it('are not remembered as "no tags"', async () => {
    http.seraph = { status: 500, body: null };
    expect(await service.lookup('Notch')).toMatchObject({ tags: [], incomplete: true });
    http.seraph = tagged;
    const again = await service.lookup('Notch');
    expect(again.tags).toHaveLength(1);
    expect(again.incomplete).toBeUndefined();
  });

  it('keep the tags of the service that did answer available for badges', async () => {
    http.urchin = { status: 500, body: null };
    http.seraph = tagged;
    await service.lookup('Notch');
    expect(service.peek('Notch')?.tags).toHaveLength(1);
  });
});

it('asks each service once for a roster that is looked up twice at the same time', async () => {
  const names = Array.from({ length: 16 }, (_, i) => `p${i}`);
  names.forEach((n, i) => tabUuids.set(n, UUID.slice(0, 30) + String(i).padStart(2, '0')));
  const [ranking, alerts] = await Promise.all([service.lookupMany(names), service.lookupMany(names)]);
  expect(http.calls.filter(c => c.url.includes('urchin'))).toHaveLength(1);
  expect(http.calls.filter(c => c.url.includes('seraph'))).toHaveLength(16);
  expect([ranking.size, alerts.size]).toEqual([16, 16]);
});

it('leaves a nick out, whose uuid belongs to no account, so that Urchin answers for the others', async () => {
  tabUuids.set('somenick', UUID.slice(0, 12) + '1' + UUID.slice(13));
  await service.lookupMany(['Notch', 'SomeNick']);
  expect(http.calls.filter(c => c.url.includes('urchin')).map(c => c.body)).toEqual([{ uuids: [UUID] }]);
  expect(http.calls.filter(c => c.url.includes('seraph'))).toHaveLength(1);
});
