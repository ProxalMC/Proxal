import { describe, expect, it, vi } from 'vitest';
import { Mojang } from '../src/core/Mojang';

const UUID = '069a79f444e94726a5befca90e38aaf5';

describe('Mojang', () => {
  it('returns the uuid without dashes, or null for a name nobody has', async () => {
    const known = new Mojang(async () => ({ status: 200, body: { id: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Notch' } }));
    expect(await known.uuid('Notch')).toBe(UUID);
    expect(await new Mojang(async () => ({ status: 404, body: null })).uuid('SomeNick')).toBeNull();
  });

  it('is asked once for a name, however many plugins want it', async () => {
    const get = vi.fn(async () => ({ status: 200, body: { id: UUID } }));
    const mojang = new Mojang(get);
    await Promise.all([mojang.uuid('Notch'), mojang.uuid('notch')]);
    await mojang.uuid('Notch');
    expect(get).toHaveBeenCalledOnce();
  });

  it('is left alone after a 429, and says what went wrong', async () => {
    const get = vi.fn(async () => ({ status: 429, body: null, retryAfterMs: 10_000 }));
    const mojang = new Mojang(get);
    for (const name of ['a', 'b']) await expect(mojang.uuid(name)).rejects.toMatchObject({ kind: 'rate-limited' });
    expect(get).toHaveBeenCalledOnce();
    await expect(new Mojang(async () => { throw new Error('ENOTFOUND'); }).uuid('a')).rejects.toMatchObject({ kind: 'network', message: 'ENOTFOUND' });
  });
});
