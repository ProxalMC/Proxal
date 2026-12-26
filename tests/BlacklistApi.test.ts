import { describe, it, expect } from 'vitest';
import { BlacklistError, FetchJsonClient, JsonHttpClient, JsonRequest, JsonResponse } from '../plugins/blacklist/Http';
import { UrchinApi } from '../plugins/blacklist/UrchinApi';
import { SeraphApi, parseSeraphPayload, parseTooltip } from '../plugins/blacklist/SeraphApi';

const UUID = '069a79f444e94726a5befca90e38aaf5';

class FakeHttp implements JsonHttpClient {
  calls: JsonRequest[] = [];
  private responses: Array<{ match: string; response: JsonResponse }> = [];

  on(match: string, response: JsonResponse): this {
    this.responses.push({ match, response });
    return this;
  }

  async request(req: JsonRequest): Promise<JsonResponse> {
    this.calls.push(req);
    const hit = this.responses.find(r => req.url.includes(r.match));
    return hit ? hit.response : { status: 404, body: null };
  }
}

it('says why a request did not get through, which fetch keeps in the cause', async () => {
  const error = await new FetchJsonClient().request({ method: 'GET', url: 'http://127.0.0.1:1/' }).catch((e: Error) => e);
  expect(error).toBeInstanceOf(BlacklistError);
  expect((error as Error).message).not.toBe('fetch failed');
});

describe('UrchinApi', () => {
  it('batches uuids into one request and keys the answer undashed', async () => {
    const http = new FakeHttp().on('/v3/players', {
      status: 200,
      body: { players: { '069A79F4-44E9-4726-A5BE-FCA90E38AAF5': [{ tag_type: 'sniper', reason: 'sniped' }] } },
    });
    const api = new UrchinApi(http, () => 'key');

    const tags = await api.batchLookup(['069a79f4-44e9-4726-a5be-fca90e38aaf5']);

    expect(http.calls).toHaveLength(1);
    expect(http.calls[0].method).toBe('POST');
    expect(http.calls[0].body).toEqual({ uuids: [UUID] });
    expect(http.calls[0].headers?.['X-API-Key']).toBe('key');
    expect(tags.get(UUID)?.[0].tag_type).toBe('sniper');
  });

  it('skips the request entirely for an empty batch', async () => {
    const http = new FakeHttp();
    const api = new UrchinApi(http, () => 'key');

    expect(await api.batchLookup([])).toEqual(new Map());
    expect(http.calls).toHaveLength(0);
  });

  it('treats an unknown name as no tags rather than a failure', async () => {
    const http = new FakeHttp().on('/v3/player/tags', { status: 404, body: null });
    const api = new UrchinApi(http, () => 'key');

    expect(await api.lookupByName('Ghost')).toEqual([]);
  });

  it('maps 401 to a bad-key error and 429 to rate-limited', async () => {
    const unauthorised = new UrchinApi(
      new FakeHttp().on('/v3/player/tags', { status: 401, body: { error: 'Invalid API key.' } }),
      () => 'key',
    );
    await expect(unauthorised.lookupByName('Notch')).rejects.toMatchObject({ kind: 'bad-key' });

    const limited = new UrchinApi(
      new FakeHttp().on('/v3/player/tags', { status: 429, body: null }),
      () => 'key',
    );
    await expect(limited.lookupByName('Notch')).rejects.toMatchObject({ kind: 'rate-limited' });
  });

  it('refuses to call out without a key', async () => {
    const http = new FakeHttp();
    const api = new UrchinApi(http, () => '  ');

    await expect(api.lookupByName('Notch')).rejects.toBeInstanceOf(BlacklistError);
    expect(http.calls).toHaveLength(0);
    expect(api.hasKey()).toBe(false);
  });

  it('accepts a rate-limited key as valid', async () => {
    const api = new UrchinApi(new FakeHttp().on('/v3/player/tags', { status: 429, body: null }), () => 'key');
    await expect(api.validateKey()).resolves.toBe(true);
  });
});

describe('parseTooltip', () => {
  it('splits the reason from the tagger', () => {
    expect(parseTooltip('Blacklist: closet cheating (3 months ago by hexze)')).toEqual({
      reason: 'closet cheating',
      tagger: 'Hexze',
    });
  });

  it('handles a tooltip with no tagger', () => {
    expect(parseTooltip('sniping')).toEqual({ reason: 'sniping', tagger: null });
  });

  it('returns nulls for a missing tooltip', () => {
    expect(parseTooltip(undefined)).toEqual({ reason: null, tagger: null });
  });
});

describe('parseSeraphPayload', () => {
  it('returns one tag per list the player is on', () => {
    const tags = parseSeraphPayload({
      data: {
        blacklist: {
          tagged: true,
          report_type: 'cheating_blatant',
          verified: true,
          tooltip: 'Blacklist: killaura (2 days ago by jjup)',
          timestamp: 1_700_000_000_000,
        },
        annoylist: { tagged: true, report_type: 'annoying', tooltip: 'spam' },
        bot: { tagged: false },
      },
    });

    expect(tags).toHaveLength(2);
    expect(tags[0]).toMatchObject({
      list: 'blacklist',
      reportType: 'cheating_blatant',
      verified: true,
      reason: 'killaura',
      tagger: 'Jjup',
      addedAt: 1_700_000_000_000,
    });
    expect(tags[1].list).toBe('annoylist');
  });

  it('returns nothing for an untagged player', () => {
    expect(parseSeraphPayload({ data: { blacklist: { tagged: false } } })).toEqual([]);
    expect(parseSeraphPayload(null)).toEqual([]);
  });
});

describe('SeraphApi', () => {
  it('sends the key header and strips dashes from the uuid', async () => {
    const http = new FakeHttp().on('/blacklist', { status: 200, body: { data: {} } });
    const api = new SeraphApi(http, () => 'seraph-key');

    await api.lookup('069a79f4-44e9-4726-a5be-fca90e38aaf5');

    expect(http.calls[0].url).toBe(`https://api.seraph.si/${UUID}/blacklist`);
    expect(http.calls[0].headers?.['seraph-api-key']).toBe('seraph-key');
  });

  it('treats an unknown player as no tags', async () => {
    const api = new SeraphApi(new FakeHttp().on('/blacklist', { status: 404, body: null }), () => 'k');
    expect(await api.lookup(UUID)).toEqual([]);
  });

  it('maps 403 to a bad-key error', async () => {
    const api = new SeraphApi(new FakeHttp().on('/blacklist', { status: 403, body: null }), () => 'k');
    await expect(api.lookup(UUID)).rejects.toMatchObject({ kind: 'bad-key', service: 'seraph' });
  });
});
