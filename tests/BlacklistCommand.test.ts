import { describe, it, expect, vi, beforeEach } from 'vitest';
import { blacklistCommand } from '../plugins/blacklist/Command';
import type { BlacklistConfig } from '../plugins/blacklist/types';
import { commandRig } from './helpers/plugin';

let rig: ReturnType<typeof commandRig<BlacklistConfig>>;
const blacklist = { check: vi.fn(async () => {}), test: vi.fn(async () => {}), clearCache: vi.fn(), onConfigChanged: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  rig = commandRig('blacklist', (ctx, args) => blacklistCommand(ctx, blacklist, args));
});

describe('/proxal bl', () => {
  it('reports the status of both keys', async () => {
    rig.config.urchinApiKey = 'x';
    await rig.type('/proxal bl');
    expect(rig.text()).toContain('Urchin');
    expect(rig.text()).toContain('Seraph');
  });

  it('saves each key separately and drops the cache', async () => {
    await rig.type('/proxal bl urchinkey abc');
    await rig.type('/proxal bl seraphkey def');
    expect(rig.config).toMatchObject({ urchinApiKey: 'abc', seraphApiKey: 'def' });
    expect(rig.save).toHaveBeenCalledTimes(2);
    expect(blacklist.clearCache).toHaveBeenCalledTimes(2);
  });

  it('rejects a key command with nothing to save', async () => {
    await rig.type('/proxal bl urchinkey');
    expect(rig.config.urchinApiKey).toBe('');
    expect(rig.text()).toContain('Usage');
  });

  it('passes check and test through to the engine', async () => {
    await rig.type('/proxal bl check Notch');
    await rig.type('/proxal bl test');
    expect(blacklist.check).toHaveBeenCalledWith('Notch');
    expect(blacklist.test).toHaveBeenCalled();
  });

  it('applies a config menu click, saves it and tells the engine', async () => {
    await rig.type('/proxal bl set alerts.sound toggle');
    expect(rig.config.alerts.sound).toBe(false);
    expect(rig.save).toHaveBeenCalled();
    expect(blacklist.onConfigChanged).toHaveBeenCalled();
  });

  it('complains about a field it cannot change', async () => {
    await rig.type('/proxal bl set nonsense up');
    expect(rig.text()).toContain('Cannot change');
  });
});
