import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyOf, labelOf, parseLayout } from '../plugins/quickbuy/Layout';
import type { Item } from '../plugins/quickbuy/Guide';
import { CoreRig, chatOf } from './helpers/core';
import { PLUGINS } from './helpers/plugin';
import { Player, until, wait } from './helpers/proxy';

describe('Layout', () => {
  it('reads what Hypixel has saved, and tells empty slots from none at all', () => {
    const { quickBuy, hotbar } = parseLayout('A', { stats: { Bedwars: { favourites_2: 'wool,null,tnt', favorite_slots: 'Melee,Pickaxe,null' } } });
    expect(quickBuy).toEqual(['wool', null, 'tnt', ...Array(18).fill(null)]);
    expect(hotbar).toEqual(['Melee', 'Pickaxe', ...Array(7).fill(null)]);
    expect(parseLayout('A', { stats: {} })).toEqual({ player: 'A', quickBuy: null, hotbar: null });
  });

  it.each([
    ['chainmail_boots', '§aPermanent Chainmail Armor'], ['chainmail_boots', 'Chainmail Boots'], ['shears', 'Permanent Shears'],
    ['wooden_pickaxe', 'Wooden Pickaxe (Efficiency I)'], ['speed_ii_potion_(45_seconds)', 'Speed II Potion'],
    ['jump_v_potion_(45_seconds)', '§cJump V Potion (45 seconds)'], ['bow_(power_i__punch_i)', 'Bow (Power I, Punch I)'],
    ['blast-proof_glass', 'Blast-Proof Glass'], ['compact_pop-up_tower', 'Compact Pop-up Tower'], ['tnt', 'TNT'],
  ])('knows that %s is "%s"', (id, name) => expect(keyOf(id)).toBe(keyOf(name)));

  it('does not mix up the bows', () => {
    expect(new Set(['bow', 'bow_(power_i)', 'bow_(power_i__punch_i)'].map(keyOf)).size).toBe(3);
  });

  it('writes ids the way people do', () => {
    expect(['speed_ii_potion_(45_seconds)', 'tnt', 'bow_(power_i__punch_i)', 'jump_v_potion_(45_seconds)'].map(labelOf))
      .toEqual(['Speed II Potion (45 Seconds)', 'TNT', 'Bow (Power I, Punch I)', 'Jump V Potion (45 Seconds)']);
  });
});

/** An item with a name, as the server sends it. */
const item = (name: string, blockId = 1): Item => ({
  blockId, itemCount: 1, itemDamage: 0,
  nbtData: { type: 'compound', name: '', value: { display: { type: 'compound', value: { Name: { type: 'string', value: `§a${name}` } } } } },
});
const AIR: Item = { blockId: -1 };
const EMPTY = item('Empty slot!', 160);
const nameOf = (i: Item): string => String(((i.nbtData?.value['display'] as { value: Record<string, { value: string }> } | undefined)?.value['Name'])?.value ?? '').replace(/§./g, '');

describe('copying', () => {
  let rig: CoreRig;
  let player: Player;
  let bedwars: Record<string, unknown> | undefined;
  /** What the player has on screen, by window and slot. */
  let screen: Item[] = [];
  let windowId = 0;

  beforeEach(async () => {
    rig = new CoreRig();
    bedwars = { favourites_2: 'wool,null,bow_(power_i),new_thing', favorite_slots: 'Melee,Pickaxe,null,Tools' };
    vi.stubGlobal('fetch', async (url: string) => {
      const name = /profiles\/minecraft\/(\w+)/.exec(url)?.[1];
      const body = name ? { id: '069a79f444e94726a5befca90e38aaf5', name } : { success: true, player: name === 'Nobody' ? null : { stats: { Bedwars: bedwars } } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
  });
  afterEach(async () => {
    await rig.stop();
    vi.unstubAllGlobals();
  });

  const type = (message: string): void => player.write('chat', { message });
  const says = (text: string): Promise<void> => until(() => chatOf(player).includes(text));

  async function start(copy = true, hypixelApiKey = 'k'): Promise<void> {
    await rig.start({ plugins: { bedwars: { enabled: true }, quickbuy: { enabled: true } } }, PLUGINS);
    rig.core.plugins.changeSettings('bedwars', { hypixelApiKey });
    player = await rig.join();
    player.on('packet', (data: Record<string, unknown>, meta: { name: string }) => {
      if (data['windowId'] !== windowId) return;
      if (meta.name === 'window_items') screen = data['items'] as Item[];
      if (meta.name === 'set_slot') screen[data['slot'] as number] = data['item'] as Item;
    });
    if (!copy) return;
    type('/proxal shop Alice copy');
    await says('Copying the shop of Alice');
  }

  /** Opens a menu like Hypixel does. `slots` are those that are not empty. */
  async function open(title: string, slots: Record<number, Item>): Promise<void> {
    windowId++;
    screen = [];
    const server = rig.servers.hypixel.latest;
    server.write('open_window', { windowId, inventoryType: 'minecraft:chest', windowTitle: JSON.stringify({ text: title }), slotCount: 54 });
    server.write('window_items', { windowId, items: Array.from({ length: 90 }, (_, i) => slots[i] ?? AIR) });
    await until(() => screen.length === 90);
  }
  const quickBuy = (slots: Record<number, Item> = {}): Record<number, Item> => ({
    ...Object.fromEntries([10, 19, 28].flatMap(first => Array.from({ length: 7 }, (_, i) => [first + i, EMPTY]))), ...slots,
  });
  const CATEGORIES = Object.fromEntries(['Blocks', 'Melee', 'Pickaxe', 'Axe', 'Shears', 'Ranged', 'Potions', 'Utility'].map((name, i) => [10 + i, item(name)]));

  /** The slots that are marked, with what they say. */
  const marks = (): Record<number, string> => Object.fromEntries(screen.flatMap((i, slot) => (i.nbtData?.value['proxal'] ? [[slot, nameOf(i)]] : [])));
  /** Clicks on what is on screen, and returns what the server hears of it. */
  async function click(slot: number): Promise<Record<string, unknown>> {
    const { received } = rig.servers.hypixel;
    const clicks = () => received.filter(p => p.name === 'window_click');
    const { length } = clicks();
    player.write('window_click', { windowId, slot, mouseButton: 0, action: 1, mode: 0, item: screen[slot] });
    await until(() => clicks().length > length);
    return clicks().at(-1)!.data;
  }

  it('shows a layout with a button to copy it', async () => {
    await start(false);
    type('/proxal shop Alice');
    await says('[Copy]');
    expect(chatOf(player)).toContain('1. Wool, empty, Bow (Power I), New Thing, empty');
    expect(chatOf(player)).toContain('Hotbar: Melee, Pickaxe, empty, Tools');
  });

  it('leads through the menus, and the server hears of its own items only', async () => {
    await start();
    await open('Bed Wars Menu', { 11: item('Sandstone'), 15: item('Game Settings') });
    expect(marks()).toEqual({ 15: 'Click: Game Settings' });
    expect(await click(15)).toMatchObject({ slot: 15, item: item('Game Settings') });

    await open('Bed Wars Settings', { 28: item('Hotbar Manager'), 29: item('Edit Quick Buy') });
    expect(marks()).toEqual({ 29: 'Click: Edit Quick Buy' });

    await open('Edit Quick Buy', quickBuy());
    expect(marks()).toEqual({ 10: 'Click: Wool goes here' });
    expect((await click(10))['item']).toEqual(EMPTY);

    await open('Adding to Quick Buy...', { 10: item('Hardened Clay'), 11: item('Wool') });
    expect(marks()).toEqual({ 11: 'Click: Wool' });
    expect((await click(11))['item']).toEqual(item('Wool'));

    // The second slot is empty in the layout and is left out.
    await open('Edit Quick Buy', quickBuy({ 10: item('Wool') }));
    expect(marks()).toEqual({ 12: 'Click: Bow (Power I) goes here' });
    await click(12);
    await open('Adding to Quick Buy...', { 10: item('Bow'), 50: item('Next Page (2/3)') });
    expect(marks()).toEqual({ 50: 'Click: Next Page' });
    await click(50);
    // Hypixel may close a menu before it opens the next one.
    rig.servers.hypixel.latest.write('close_window', { windowId });
    await open('Adding to Quick Buy...', { 10: item('Bow (Power I, Punch I)'), 11: item('Bow (Power I)') });
    expect(marks()).toEqual({ 11: 'Click: Bow (Power I)' });

    // One that is in no menu does not hold up the rest.
    await open('Edit Quick Buy', quickBuy({ 10: item('Wool'), 12: item('Bow (Power I)'), 16: item('TNT') }));
    expect(marks()).toEqual({ 13: 'Click: New Thing goes here' });
    await click(13);
    await open('Adding to Quick Buy...', { 10: item('Bow') });
    expect(marks()).toEqual({});
    await open('Edit Quick Buy', quickBuy({ 10: item('Wool'), 12: item('Bow (Power I)'), 16: item('TNT') }));
    await says('(new_thing)');
    await says('Your Quick Buy is that of Alice now. They leave 1 of your slots empty');
    expect(marks()).toEqual({});

    await open('Bed Wars Settings', { 28: item('Hotbar Manager'), 29: item('Edit Quick Buy') });
    expect(marks()).toEqual({ 28: 'Click: Hotbar Manager' });
    expect(rig.plugins()['quickbuy']!['errors']).toEqual([]);
  });

  it('keeps up with a hotbar that changes slot by slot', async () => {
    await start();
    await open('Hotbar Manager', { ...CATEGORIES, 27: item('Melee'), 28: item('Blocks'), 29: item('Shears') });
    expect(marks()).toEqual({ 12: '1. Click: Pickaxe', 19: '2. Put Pickaxe in the slot below' });
    expect((await click(12))['item']).toEqual(item('Pickaxe'));

    const set = (slot: number, to: Item): void => rig.servers.hypixel.latest.write('set_slot', { windowId, slot, item: to });
    set(28, item('Pickaxe'));
    await until(() => marks()[20] !== undefined);
    expect(marks()).toEqual({ 20: 'Click the slot below to empty it' });
    expect(nameOf(screen[12]!)).toBe('Pickaxe');
    expect(screen[19]).toMatchObject(AIR);

    set(29, AIR);
    await says('Your hotbar is that of Alice now.');
    expect(chatOf(player)).toContain('Tools is not in this menu');
    await until(() => Object.keys(marks()).length === 0);
  });

  it('follows the slot that was clicked, not the one that was marked', async () => {
    await start();
    await open('Edit Quick Buy', quickBuy());
    await click(12);
    await open('Adding to Quick Buy...', { 10: item('Wool'), 11: item('Bow (Power I)') });
    expect(marks()).toEqual({ 11: 'Click: Bow (Power I)' });
  });

  it('stays out of the shop in a game, and clicks nothing by itself', async () => {
    await start();
    await open('Quick Buy', quickBuy({ 19: item('Wool') }));
    expect(marks()).toEqual({});
    await open('Adding to Quick Buy...', { 19: item('Wool') });
    expect(marks()).toEqual({});
    await open('Edit Quick Buy', quickBuy());
    await wait(100);
    expect(rig.servers.hypixel.received.filter(p => p.name === 'window_click')).toEqual([]);
    expect(rig.servers.hypixel.chats()).toEqual([]);
  });

  it.each(['by command', 'with the plugin'])('puts the menu back when it is stopped %s', async (how) => {
    await start();
    await open('Edit Quick Buy', quickBuy());
    if (how === 'by command') type('/proxal shop');
    else rig.core.plugins.setEnabled('quickbuy', false);
    await until(() => Object.keys(marks()).length === 0);
    expect(screen[10]).toEqual(EMPTY);
  });

  it('says why there is nothing to copy', async () => {
    bedwars = undefined;
    await start(false);
    type('/proxal shop Alice');
    await says('Alice never changed their shop');
    type('/proxal shop §a');
    await says('is not a player name');
  });

  it('says that the key is missing', async () => {
    await start(false, '');
    type('/proxal shop Alice');
    await says('No Hypixel API key configured');
    expect(rig.plugins()['quickbuy']!['errors']).toEqual([]);
  });
});
