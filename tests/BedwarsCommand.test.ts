import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bedwarsCommand, IBedwarsForCmd } from '../plugins/bedwars/Command';
import type { BedwarsConfig } from '../plugins/bedwars/types';
import { commandRig } from './helpers/plugin';

let rig: ReturnType<typeof commandRig<BedwarsConfig>>;
const bedwars = {
  showStats: vi.fn(async () => {}), requestWho: vi.fn(), clearCache: vi.fn(), onConfigChanged: vi.fn(), describeActionbar: () => ['sidebar'],
  setPrivateMode: vi.fn(() => true), isPrivateGame: () => true, isSuppressed: () => true,
} satisfies IBedwarsForCmd;

beforeEach(() => {
  vi.clearAllMocks();
  rig = commandRig('bedwars', (ctx, args) => bedwarsCommand(ctx, bedwars, args));
});

describe('/proxal bw', () => {
  it('opens its section index, and a section only its own rows', async () => {
    await rig.type('/proxal bw config');
    expect(rig.text()).toContain('/proxal bw config ranking');
    expect(rig.text()).not.toContain('/proxal bw set');

    rig.clear();
    await rig.type('/proxal bw config ranking');
    expect(rig.text()).toContain('teamRanking.weights.fkdr');
    expect(rig.text()).not.toContain('autoWho');
  });

  it('shows the section again that a click came from', async () => {
    await rig.type('/proxal bw set autoWho toggle');
    expect(rig.config.autoWho).toBe(false);
    expect(rig.save).toHaveBeenCalledOnce();
    expect(bedwars.onConfigChanged).toHaveBeenCalledOnce();
    expect(rig.text()).toContain('Auto /who');
    expect(rig.text()).not.toContain('Threat weights');
  });

  it('saves a key, looks players up and pins private games', async () => {
    for (const line of ['/proxal bw setkey abc', '/proxal bw stats Alice', '/proxal bw who', '/proxal bw private on']) await rig.type(line);
    expect(rig.config.hypixelApiKey).toBe('abc');
    expect(bedwars.clearCache).toHaveBeenCalled();
    expect(bedwars.showStats).toHaveBeenCalledWith('Alice');
    expect(bedwars.requestWho).toHaveBeenCalled();
    expect(bedwars.setPrivateMode).toHaveBeenCalledWith('on');
  });
});
