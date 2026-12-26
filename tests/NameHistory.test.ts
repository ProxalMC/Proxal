import { describe, it, expect, vi } from 'vitest';
import { NameHistoryApi, NameHistoryError, parseHistory } from '../plugins/namehistory/NameHistoryApi';
import { NameHistoryService } from '../plugins/namehistory/NameHistoryService';
import { formatHistory } from '../plugins/namehistory/NameHistoryFormatter';
import { StatsCache } from '../src/utils/StatsCache';
import { NameHistoryConfig, NameHistoryEntry } from '../plugins/namehistory/types';

const CONFIG: NameHistoryConfig = { historyAmount: 5, cacheTtlMs: 60_000 };

function fakeHttp(response: { status: number; body: unknown }) {
  return { get: vi.fn().mockResolvedValue(response) };
}

function service(overrides: Partial<Parameters<typeof buildDeps>[0]> = {}) {
  const deps = buildDeps(overrides);
  return { svc: new NameHistoryService(deps), deps };
}

function buildDeps(overrides: Record<string, unknown> = {}) {
  const sendChat = vi.fn();
  return {
    api: { fetchHistory: vi.fn().mockResolvedValue([{ name: 'Old', changedToAt: null }]) } as never,
    cache: new StatsCache<NameHistoryEntry[] | null>(() => 60_000),
    resolveUuid: vi.fn().mockResolvedValue('069a79f444e94726a5befca90e38aaf5'),
    getConfig: () => CONFIG,
    sendChat,
    ...overrides,
  } as never as ConstructorParameters<typeof NameHistoryService>[0] & { sendChat: typeof sendChat };
}

describe('parseHistory', () => {
  it('reads the documented shape', () => {
    const parsed = parseHistory({
      code: 200,
      history: [{ name: 'Old' }, { name: 'New', changedToAt: '2021-04-01' }],
    });
    expect(parsed).toEqual([
      { name: 'Old', changedToAt: null },
      { name: 'New', changedToAt: '2021-04-01' },
    ]);
  });

  it('accepts a plain string list and epoch timestamps', () => {
    expect(parseHistory({ history: ['A', 'B'] })).toEqual([
      { name: 'A', changedToAt: null },
      { name: 'B', changedToAt: null },
    ]);
    const parsed = parseHistory({ history: [{ name: 'B', changed_to_at: 1609459200000 }] });
    expect(parsed?.[0].changedToAt).toBe('2021-01-01');
  });

  it('rejects error codes and junk', () => {
    expect(parseHistory({ code: 404, history: [] })).toBeNull();
    expect(parseHistory(null)).toBeNull();
    expect(parseHistory({ history: 'nope' })).toBeNull();
  });
});

describe('NameHistoryApi', () => {
  it('strips dashes from the UUID it queries', async () => {
    const http = fakeHttp({ status: 200, body: { code: 200, history: [{ name: 'Old' }] } });
    await new NameHistoryApi(http).fetchHistory('069a79f4-44e9-4726-a5be-fca90e38aaf5');
    expect(http.get.mock.calls[0][0]).toContain('uuid=069a79f444e94726a5befca90e38aaf5');
  });

  it('returns null for 404 and for an empty history', async () => {
    expect(await new NameHistoryApi(fakeHttp({ status: 404, body: null })).fetchHistory('u')).toBeNull();
    expect(await new NameHistoryApi(fakeHttp({ status: 200, body: { history: [] } })).fetchHistory('u')).toBeNull();
  });

  it('raises a typed error when rate limited', async () => {
    const api = new NameHistoryApi(fakeHttp({ status: 429, body: null }));
    await expect(api.fetchHistory('u')).rejects.toBeInstanceOf(NameHistoryError);
  });
});

describe('formatHistory', () => {
  it('heads the original name and numbers the rest', () => {
    const lines = formatHistory('New', [
      { name: 'Old', changedToAt: null },
      { name: 'New', changedToAt: '2021-04-01' },
    ], 5);
    expect(lines.join('\n')).toContain('Original Name:§6 Old');
    expect(lines.join('\n')).toContain('1. §eNew §7(2021-04-01)');
  });

  it('trims to the configured amount and says how many were hidden', () => {
    const entries = ['A', 'B', 'C', 'D'].map(name => ({ name, changedToAt: null }));
    const text = formatHistory('D', entries, 2).join('\n');
    expect(text).toContain('§eB');
    expect(text).not.toContain('§eC');
    expect(text).toContain('and 2 more');
  });

  it('says so when the account never renamed', () => {
    const text = formatHistory('Old', [{ name: 'Old', changedToAt: null }], 5).join('\n');
    expect(text).toContain('never changed name');
  });
});

describe('NameHistoryService', () => {
  it('caches a lookup so a repeat query makes no request', async () => {
    const { svc, deps } = service();
    await svc.lookup('Notch');
    await svc.lookup('notch');
    expect(deps.api.fetchHistory).toHaveBeenCalledTimes(1);
  });

  it('reports a nick rather than printing an empty table', async () => {
    const { svc, deps } = service({ resolveUuid: vi.fn().mockResolvedValue(null) });
    await svc.show('Nicked');
    expect((deps.sendChat as ReturnType<typeof vi.fn>).mock.calls[0][0].join('')).toContain('No name history');
  });

  it('turns a rate limit into a readable line', async () => {
    const api = { fetchHistory: vi.fn().mockRejectedValue(new NameHistoryError('rate-limited', 'x')) };
    const { svc, deps } = service({ api: api as never });
    await svc.show('Notch');
    expect((deps.sendChat as ReturnType<typeof vi.fn>).mock.calls[0][0].join('')).toContain('rate limited');
  });
});
