import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HypixelApi } from '../plugins/bedwars/HypixelApi';
import { SeraphApi } from '../plugins/blacklist/SeraphApi';
import { UrchinApi } from '../plugins/blacklist/UrchinApi';

const UUID = '069a79f444e94726a5befca90e38aaf5';
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('after a 429', () => {
  const setup = () => {
    const answer: { status: number; body: unknown; retryAfterMs?: number } = { status: 429, body: null, retryAfterMs: 10_000 };
    const send = vi.fn(async (_req: unknown) => answer);
    const hypixel = new HypixelApi({ get: send }, () => 'k');
    const urchin = new UrchinApi({ request: send }, () => 'k');
    const seraph = new SeraphApi({ request: send }, () => 'k');
    return { answer, send, hypixel, urchin, seraph };
  };

  it.each(['hypixel', 'urchin', 'seraph'] as const)('%s is left alone until the wait is over', async (name) => {
    const { answer, send, hypixel, urchin, seraph } = setup();
    const lookup = () => (name === 'hypixel' ? hypixel.fetchStats(UUID) : name === 'urchin' ? urchin.batchLookup([UUID]) : seraph.lookup(UUID));

    for (let i = 0; i < 3; i++) await expect(lookup()).rejects.toMatchObject({ kind: 'rate-limited' });
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_000);
    Object.assign(answer, { status: 200, body: { success: true, player: null, players: {}, data: {} } });
    await lookup();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('the Urchin key test still asks, and still passes', async () => {
    const { send, urchin } = setup();
    await expect(urchin.batchLookup([UUID])).rejects.toThrow();
    expect(await urchin.validateKey()).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('before a 429', () => {
  it('stops at the last request the API has left, and goes on in the next window', async () => {
    let left = 3;
    const send = vi.fn(async () => ({ status: 200, body: { success: true, player: null }, remaining: --left, retryAfterMs: 60_000 }));
    const api = new HypixelApi({ get: send }, () => 'k');
    await api.fetchStats(UUID);

    // A whole roster at once: none of these has an answer when the next one leaves.
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => api.fetchStats(UUID)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(60_000);
    left = 100;
    await api.fetchStats(UUID);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('ignores a reset time that cannot be a wait', async () => {
    const send = vi.fn(async () => ({ status: 200, body: { success: true, player: null }, remaining: 0, retryAfterMs: 1.7e12 }));
    const api = new HypixelApi({ get: send }, () => 'k');
    await api.fetchStats(UUID);
    await api.fetchStats(UUID);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
