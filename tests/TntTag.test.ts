import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import TntTag, {
  HELMET_SLOT,
  applyStep,
  defaultSettings,
  renderMenu,
  barText,
  bossFraction,
  parseDisplays,
  OWN_HELMET_SLOT,
  TNT_ID,
  formatFuse,
  fuseColor,
  fuseFromSidebar,
  isTnt,
  isTntTagSidebar,
  parseSeconds,
  taggedSelf,
} from '../plugins/tnttag';
import type { Settings } from '../plugins/tnttag';
import { defaultsOf, hostRig } from './helpers/plugin';

describe('isTntTagSidebar', () => {
  test('accepts the header Hypixel draws in game', () => {
    expect(isTntTagSidebar('§e§lTNT TAG§r')).toBe(true);
    expect(isTntTagSidebar('§e§lTNTTAG')).toBe(true);
  });

  test('rejects every other game', () => {
    expect(isTntTagSidebar('§e§lBED WARS')).toBe(false);
    expect(isTntTagSidebar('§e§lTNT RUN')).toBe(false);
    expect(isTntTagSidebar(undefined)).toBe(false);
  });
});

describe('parseSeconds', () => {
  test('reads a clock', () => {
    expect(parseSeconds('§7Time Left: §a1:05')).toBe(65);
    expect(parseSeconds('Time: 0:07')).toBe(7);
  });

  test('reads a spelled-out count', () => {
    expect(parseSeconds('The TNT explodes in 7 seconds!')).toBe(7);
    expect(parseSeconds('§cTNT: §f12s')).toBe(12);
  });

  test('reads a bare number only on a line that named a timer', () => {
    expect(parseSeconds('Time: 7')).toBe(7);
    expect(parseSeconds('Kills: 7')).toBeNull();
  });

  test('a clock wins over a number elsewhere on the line', () => {
    expect(parseSeconds('TNT 3 tags - 0:09')).toBe(9);
  });
});

describe('fuseFromSidebar', () => {
  test('prefers the TNT row over the round clock', () => {
    const lines = ['§e§lTNT TAG', '§7Time Left: §a4:32', '§cTNT: §f0:08', '§7Players: §a9'];
    expect(fuseFromSidebar(lines)).toBe(8);
  });

  test('falls back to the only timer row there is', () => {
    expect(fuseFromSidebar(['§7Time Left: §a0:42', '§7Players: §a9'])).toBe(42);
  });

  test('a sidebar with no timer reads as none', () => {
    expect(fuseFromSidebar(['§e§lTNT TAG', '§7Players: §a9', '§7Kills: §a3'])).toBeNull();
  });
});

describe('fuseColor', () => {
  test('runs from green down to dark red', () => {
    expect(fuseColor(30)).toBe('§a');
    expect(fuseColor(9)).toBe('§e');
    expect(fuseColor(4)).toBe('§c');
    expect(fuseColor(1)).toBe('§4');
  });
});

describe('formatFuse', () => {
  test('whole seconds under a minute, m:ss above', () => {
    expect(formatFuse(7)).toBe('7');
    expect(formatFuse(6.2)).toBe('7'); // a part-second still reads as its own second
    expect(formatFuse(65)).toBe('1:05');
  });
});

describe('isTnt / taggedSelf', () => {
  test('only the TNT block counts', () => {
    expect(isTnt({ blockId: TNT_ID })).toBe(true);
    expect(isTnt({ blockId: 1 })).toBe(false);
    expect(isTnt(null)).toBe(false);
  });

  test('the tag announcement is recognised', () => {
    expect(taggedSelf('You are now it!')).toBe(true);
    expect(taggedSelf('You have been tagged by Notch')).toBe(true);
    expect(taggedSelf('Notch is now it!')).toBe(false);
  });
});

describe('parseDisplays', () => {
  test('reads one, several, all and none', () => {
    expect(parseDisplays('title')).toEqual(['title']);
    expect(parseDisplays('title,bossbar')).toEqual(['title', 'bossbar']);
    expect(parseDisplays('boss action')).toEqual(['bossbar', 'actionbar']);
    expect(parseDisplays('all')).toEqual(['title', 'actionbar', 'bossbar']);
    expect(parseDisplays('off')).toEqual([]);
  });

  test('a name that is not a display is rejected, not half-applied', () => {
    expect(parseDisplays('title,tab')).toBeNull();
    expect(parseDisplays(undefined)).toBeNull();
  });
});

describe('barText', () => {
  test('says it is yours when it is', () => {
    expect(barText(7, true, '')).toContain('you are it');
  });

  test('names the carrier otherwise', () => {
    expect(barText(7, false, '§7Notch')).toContain('Notch');
  });
});

describe('bossFraction', () => {
  test('runs from full to empty and never past either end', () => {
    expect(bossFraction(30, 30)).toBe(1);
    expect(bossFraction(15, 30)).toBe(0.5);
    expect(bossFraction(-1, 30)).toBe(0);
    expect(bossFraction(40, 30)).toBe(1);
    expect(bossFraction(5, 0)).toBe(0);
  });
});


describe('applyStep', () => {
  test('toggles a switch', () => {
    const settings = defaultSettings();
    expect(applyStep(settings, 'sound', 'toggle')).toBe(true);
    expect(settings.sound).toBe(false);
  });

  test('switches one display and leaves the others', () => {
    const settings = defaultSettings();
    applyStep(settings, 'display.bossbar', 'toggle');
    applyStep(settings, 'display.actionbar', 'toggle');
    expect(settings.display).toEqual({ title: true, actionbar: true, bossbar: true });

    applyStep(settings, 'display.title', 'toggle');
    expect(settings.display).toEqual({ title: false, actionbar: true, bossbar: true });
  });

  test('toggles the carrier names', () => {
    const settings = defaultSettings();
    expect(applyStep(settings, 'showCarriers', 'toggle')).toBe(true);
    expect(settings.showCarriers).toBe(false);
  });

  test('steps a number along its ladder and stops at the ends', () => {
    const settings = defaultSettings();
    applyStep(settings, 'soundFrom', 'up');
    expect(settings.soundFrom).toBe(8);
    for (let i = 0; i < 10; i++) applyStep(settings, 'soundFrom', 'down');
    expect(settings.soundFrom).toBe(0);
  });

  test('snaps a hand-set value onto the neighbouring rung', () => {
    const settings = { ...defaultSettings(), fallbackFuse: 23 };
    applyStep(settings, 'fallbackFuse', 'up');
    expect(settings.fallbackFuse).toBe(30);
  });

  test('refuses a field no button owns, and the wrong kind of press', () => {
    const settings = defaultSettings();
    expect(applyStep(settings, 'nonsense', 'toggle')).toBe(false);
    expect(applyStep(settings, 'sound', 'up')).toBe(false);
    expect(applyStep(settings, 'soundFrom', 'toggle')).toBe(false);
  });
});

describe('renderMenu', () => {
  const status = { inGame: true, fuse: 8 };

  test('every button carries a command a click can run', () => {
    const clicks = renderMenu(defaultSettings(), status)
      .map(c => c.clickEvent?.value)
      .filter((v): v is string => v !== undefined);

    expect(clicks).toContain('/proxal tnttag off');
    expect(clicks).toContain('/proxal tnttag set display.bossbar toggle');
    expect(clicks).toContain('/proxal tnttag set showCarriers toggle');
    expect(clicks).toContain('/proxal tnttag set soundFrom up');
    expect(clicks).toContain('/proxal tnttag set fallbackFuse down');
    expect(clicks).toContain('/proxal tnttag mode always');
    expect(clicks).toContain('/proxal tnttag reset');
    expect(clicks.every(v => v.startsWith('/proxal tnttag '))).toBe(true);
  });

  test('the live mode is lit and not clickable, the other one is', () => {
    const menu = renderMenu(defaultSettings(), status);
    expect(menu.find(c => c.text.includes('Tagged'))?.clickEvent).toBeUndefined();
    expect(menu.find(c => c.text.includes('Always'))?.clickEvent).toEqual({
      action: 'run_command',
      value: '/proxal tnttag mode always',
    });
  });

  test('warns when nothing is left to draw the fuse on', () => {
    const off = { ...defaultSettings(), display: { title: false, actionbar: false, bossbar: false } };
    const text = renderMenu(off, status).map(c => c.text).join('');
    expect(text).toContain('All three are off');
    expect(renderMenu(defaultSettings(), status).map(c => c.text).join('')).not.toContain('All three are off');
  });

  test('prints the round it is looking at', () => {
    const text = renderMenu(defaultSettings(), status).map(c => c.text).join('');
    expect(text).toContain('Fuse: §78');
    expect(renderMenu(defaultSettings(), { inGame: false, fuse: null }).map(c => c.text).join('')).toContain('—');
  });

  test('every hover explains the row it sits on', () => {
    for (const part of renderMenu(defaultSettings(), status)) {
      if (part.clickEvent) expect(part.hoverEvent?.action).toBe('show_text');
    }
  });
});

/* ------------------------------------------------------------------- host */

function makeHost() {
  const state = {
    player: { entityId: 1, x: 10, y: 64, z: -20 },
    inventory: { slots: [] as ({ blockId: number; itemDamage: number } | null)[] },
    entities: new Map<number, { type: 'player'; name?: string }>(),
    objectives: new Map<string, { displayName: string }>([['sb', { displayName: '§e§lTNT TAG' }]]),
    sidebarObjective: 'sb',
  };
  return hostRig<Settings, typeof state>('tnttag', new TntTag(), { state });
}

/** The lines the plugin put above the hotbar. */
const bars = (sent: Array<{ name: string; data: Record<string, unknown> }>): string[] => sent
  .filter(p => p.name === 'chat' && p.data['position'] === 2)
  .map(p => JSON.parse(p.data['message'] as string).text as string);

/** The text of the last title (action 0) the client was sent. */
function lastTitle(sent: Array<{ name: string; data: Record<string, unknown> }>): string | null {
  for (let i = sent.length - 1; i >= 0; i--) {
    const packet = sent[i];
    if (packet.name !== 'title' || packet.data['action'] !== 0) continue;
    return JSON.parse(packet.data['text'] as string).text as string;
  }
  return null;
}

function hasClear(sent: Array<{ name: string; data: Record<string, unknown> }>): boolean {
  return sent.some(p => p.name === 'title' && p.data['action'] === 3);
}

describe('TntTagPlugin', () => {
  let host: ReturnType<typeof makeHost>;

  beforeEach(() => {
    vi.useFakeTimers();
    host = makeHost();
    host.start();
  });
  afterEach(() => {
    host.stop();
    vi.useRealTimers();
  });

  test('draws the sidebar fuse as a title while we hold the TNT', () => {
    host.sidebar = ['§cTNT: §f0:08'];
    host.fire('s2c:entity_equipment', { entityId: 1, slot: HELMET_SLOT, item: { blockId: TNT_ID } });

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§e§l8');
  });

  test('stays quiet while someone else is it', () => {
    host.sidebar = ['§cTNT: §f0:08'];
    host.fire('s2c:entity_equipment', { entityId: 7, slot: HELMET_SLOT, item: { blockId: TNT_ID } });

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBeNull();
  });

  test('mode always shows the fuse and names who is carrying it', () => {
    host.state.entities.set(7, { type: 'player', name: 'Notch' });
    host.sidebar = ['§cTNT: §f0:08'];
    host.fire('s2c:entity_equipment', { entityId: 7, slot: HELMET_SLOT, item: { blockId: TNT_ID } });
    host.config.mode = 'always';

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§e§l8');
    const subtitle = host.sent.filter(p => p.name === 'title' && p.data['action'] === 1).pop();
    expect(JSON.parse(subtitle!.data['text'] as string).text).toContain('Notch');
  });

  test('with tagged players off, the fuse is drawn without the names', () => {
    host.state.entities.set(7, { type: 'player', name: 'Notch' });
    host.sidebar = ['§cTNT: §f0:08'];
    host.fire('s2c:entity_equipment', { entityId: 7, slot: HELMET_SLOT, item: { blockId: TNT_ID } });
    host.config.mode = 'always';
    host.config.showCarriers = false;

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§e§l8');
    const subtitle = host.sent.filter(p => p.name === 'title' && p.data['action'] === 1).pop();
    expect(JSON.parse(subtitle!.data['text'] as string).text).not.toContain('Notch');
  });

  test('a click on a menu button changes the setting and redraws the menu', () => {
    host.run('tnttag', 'set', 'showCarriers', 'toggle');
    expect(host.config.showCarriers).toBe(false);
    expect(host.save).toHaveBeenCalledOnce();
    expect(host.menus.at(-1)!.map(c => c.text).join('')).toContain('Tagged players');

    host.run('tnttag', 'reset');
    expect(host.config).toEqual(defaultsOf('tnttag'));
  });

  test('a bare command opens the menu instead of printing lines', () => {
    host.run('tnttag');
    expect(host.chat).toEqual([]);
    expect(host.menus).toHaveLength(1);
  });

  test('our own head slot counts as being it', () => {
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:05'];

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§c§l5');
  });

  test('the countdown keeps running between sidebar updates', () => {
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT explodes in 10 seconds' }) });

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§e§l10');

    vi.advanceTimersByTime(4000);
    expect(lastTitle(host.sent)).toBe('§e§l6');
  });

  test('a fuse that runs out clears the title', () => {
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 2s' }) });

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§4§l2');

    host.sent.length = 0;
    vi.advanceTimersByTime(2500);
    expect(hasClear(host.sent)).toBe(true);
  });

  test('being tagged with no readable timer starts the fallback fuse', () => {
    host.fire('s2c:chat', { position: 0, message: JSON.stringify({ text: 'You are now it!' }) });

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§a§l30');
  });

  test('nothing is drawn outside TNT Tag', () => {
    host.state.objectives.set('sb', { displayName: '§e§lBED WARS' });
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:08'];

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBeNull();
  });

  test('the last seconds beep once each', () => {
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 3s' }) });

    vi.advanceTimersByTime(2500);
    expect(host.sounds.length).toBe(3);
    expect(host.sounds.every(s => s === 'note.pling')).toBe(true);
  });

  /** Sets which displays are on, as the command would. */
  function setDisplay(...displays: string[]): void {
    host.run('tnttag', 'display', displays.join(','));
  }

  test('the action bar carries the countdown when it is picked', () => {
    setDisplay('actionbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:08'];

    vi.advanceTimersByTime(100);
    expect(bars(host.sent).pop()).toContain('8');
    expect(lastTitle(host.sent)).toBeNull();
  });

  test('the action bar is blanked once the fuse is gone', () => {
    setDisplay('actionbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 2s' }) });

    vi.advanceTimersByTime(100);
    host.sent.length = 0;
    vi.advanceTimersByTime(2500);
    expect(bars(host.sent).pop()).toBe('');
  });

  test('the boss bar is spawned once, then renamed and moved', () => {
    setDisplay('bossbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 10s' }) });

    vi.advanceTimersByTime(100);
    const spawns = host.sent.filter(p => p.name === 'spawn_entity_living');
    expect(spawns.length).toBe(1);

    vi.advanceTimersByTime(500);
    expect(host.sent.filter(p => p.name === 'spawn_entity_living').length).toBe(1);
    expect(host.sent.some(p => p.name === 'entity_teleport')).toBe(true);

    const meta = host.sent.filter(p => p.name === 'entity_metadata').pop();
    const entries = meta!.data['metadata'] as Array<Record<string, unknown>>;
    expect(entries.find(e => e['key'] === 2)!['value']).toContain('TNT');
  });

  test('the boss bar empties as the fuse burns down', () => {
    setDisplay('bossbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 20s' }) });

    vi.advanceTimersByTime(100);
    const full = (host.sent.find(p => p.name === 'spawn_entity_living')!
      .data['metadata'] as Array<Record<string, unknown>>).find(e => e['key'] === 6)!['value'] as number;

    vi.advanceTimersByTime(10_000);
    const half = ((host.sent.filter(p => p.name === 'entity_metadata').pop()!
      .data['metadata'] as Array<Record<string, unknown>>).find(e => e['key'] === 6)!['value']) as number;

    expect(full).toBeGreaterThan(195);
    expect(half).toBeGreaterThan(90);
    expect(half).toBeLessThan(110);
  });

  test('the boss entity is removed when the countdown stops', () => {
    setDisplay('bossbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.fire('s2c:chat', { position: 2, message: JSON.stringify({ text: '§cTNT: 2s' }) });

    vi.advanceTimersByTime(100);
    host.sent.length = 0;
    vi.advanceTimersByTime(2500);
    const destroy = host.sent.find(p => p.name === 'entity_destroy');
    expect((destroy!.data['entityIds'] as number[]).length).toBe(1);
  });

  test('all three displays can run at once', () => {
    setDisplay('title', 'actionbar', 'bossbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:08'];

    vi.advanceTimersByTime(100);
    expect(lastTitle(host.sent)).toBe('§e§l8');
    expect(bars(host.sent).length).toBeGreaterThan(0);
    expect(host.sent.some(p => p.name === 'spawn_entity_living')).toBe(true);
  });

  test('unloading takes every display back off screen', () => {
    setDisplay('title', 'actionbar', 'bossbar');
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:08'];
    vi.advanceTimersByTime(100);

    host.sent.length = 0;
    host.stop();
    expect(hasClear(host.sent)).toBe(true);
    expect(bars(host.sent).pop()).toBe('');
    expect(host.sent.some(p => p.name === 'entity_destroy')).toBe(true);
    vi.useRealTimers();
  });

  test('unloading takes the title back off screen', () => {
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    host.sidebar = ['§cTNT: §f0:08'];
    vi.advanceTimersByTime(100);

    host.sent.length = 0;
    host.stop();
    expect(hasClear(host.sent)).toBe(true);
    vi.useRealTimers();
  });

  test('the boss bar packets can be written by a real 1.8 server', async () => {
    const { createSerializer, states } = await import('minecraft-protocol');
    const serializer = createSerializer({ state: states.PLAY, isServer: true, version: '1.8.9', customPackets: {} }) as unknown as {
      createPacketBuffer(packet: { name: string; params: unknown }): Buffer;
    };
    setDisplay('title', 'bossbar');
    host.sidebar = ['§fExplosion in: §a8s'];
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    vi.advanceTimersByTime(300);

    expect(host.sent.some(p => p.name === 'spawn_entity_living')).toBe(true);
    for (const { name, data } of host.sent) {
      if (name !== 'chat') serializer.createPacketBuffer({ name, params: data });
    }
  });

  test('the boss bar comes back in the next round after a server change', () => {
    setDisplay('bossbar');
    host.sidebar = ['§fExplosion in: §a8s'];
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    vi.advanceTimersByTime(200);
    host.fire('s2c:respawn', { dimension: -1 });
    vi.advanceTimersByTime(200);

    expect(host.sent.filter(p => p.name === 'spawn_entity_living')).toHaveLength(2);
  });

  test('passing the TNT on takes the countdown down, even if chat announced it', () => {
    host.sidebar = ['§fExplosion in: §a8s'];
    host.fire('s2c:chat', { message: JSON.stringify({ text: 'You are now it!' }), position: 0 });
    host.state.inventory.slots[OWN_HELMET_SLOT] = { blockId: TNT_ID, itemDamage: 0 };
    vi.advanceTimersByTime(200);
    host.sent.length = 0;

    host.state.inventory.slots[OWN_HELMET_SLOT] = null;
    vi.advanceTimersByTime(200);
    expect(hasClear(host.sent)).toBe(true);
  });
});
