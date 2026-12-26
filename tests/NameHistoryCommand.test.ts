import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nameHistoryCommand } from '../plugins/namehistory/Command';
import type { NameHistoryConfig } from '../plugins/namehistory/types';
import { commandRig, defaultsOf } from './helpers/plugin';

let rig: ReturnType<typeof commandRig<NameHistoryConfig>>;
let nameHistory: { show: ReturnType<typeof vi.fn>; clearCache: ReturnType<typeof vi.fn> };

beforeEach(() => {
  nameHistory = { show: vi.fn().mockResolvedValue(undefined), clearCache: vi.fn() };
  rig = commandRig('namehistory', (ctx, args) => nameHistoryCommand(ctx, nameHistory as never, args));
});

describe('/proxal nh', () => {
  it('looks a player up', async () => {
    await rig.type('/proxal nh Notch');
    expect(nameHistory.show).toHaveBeenCalledWith('Notch');
  });

  it('shows status and usage with no argument', async () => {
    await rig.type('/proxal nh');
    expect(rig.text()).toContain('/proxal nh <player>');
    expect(nameHistory.show).not.toHaveBeenCalled();
  });

  it('persists the display amount', async () => {
    await rig.type('/proxal nh amount 12');
    expect(rig.config.historyAmount).toBe(12);
    expect(rig.save).toHaveBeenCalled();
    expect(nameHistory.show).not.toHaveBeenCalled();
  });

  it('rejects a bad amount', async () => {
    await rig.type('/proxal nh amount 0');
    expect(rig.config).toEqual(defaultsOf('namehistory'));
    expect(rig.text()).toContain('Usage');
  });

  it('clears the cache', async () => {
    await rig.type('/proxal nh clearcache');
    expect(nameHistory.clearCache).toHaveBeenCalled();
  });
});
