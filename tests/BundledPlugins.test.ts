import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CoreRig, chatOf } from './helpers/core';
import { PLUGINS } from './helpers/plugin';
import { Player, until, wait } from './helpers/proxy';
import { typeAs } from './helpers/versions';

/** The plugins that come with Proxal, as they are, in all of Proxal. */
const folders = fs.readdirSync(PLUGINS, { withFileTypes: true }).filter(file => file.isDirectory());
const IDS = folders.map(folder => folder.name).filter(name => !name.startsWith('_'));
const START = `${'▬'.repeat(30)}\nBed Wars\n${'▬'.repeat(30)}`;

let rig: CoreRig;
beforeEach(() => {
  rig = new CoreRig();
  // Answers like the web services that the plugins ask.
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const uuidOf = (name: string): string => Buffer.from(name.toLowerCase().padEnd(16, '_')).toString('hex').replace(/^(.{12})./, '$14');
    const name = /profiles\/minecraft\/(\w+)/.exec(url)?.[1];
    const stats = { achievements: { bedwars_level: 100 }, stats: { Bedwars: { final_kills_bedwars: 500, final_deaths_bedwars: 100 } } };
    const body = name ? { id: uuidOf(name), name }
      : url.includes('hypixel') ? { success: true, player: stats }
        : url.includes('urchin') ? { players: { [uuidOf('Cheater')]: (JSON.parse(String(init.body)).uuids as string[]).includes(uuidOf('Cheater')) ? [{ tag_type: 'confirmed_cheater', reason: 'caught' }] : [] } }
          : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(async () => {
  await rig.stop();
  vi.unstubAllGlobals();
});

const allOn = { plugins: Object.fromEntries(IDS.map(id => [id, { enabled: true }])) };
const type = (player: Player, message: string): void => player.write('chat', { message });

describe('what every bundled plugin keeps to', () => {
  it('imports nothing from Proxal but the SDK and types', () => {
    const files = folders.flatMap(folder => fs.readdirSync(path.join(PLUGINS, folder.name), { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.ts')).map(file => path.join(PLUGINS, folder.name, file)));
    expect(files.length).toBeGreaterThan(20);
    const wrong = files.flatMap((file) => {
      const own = path.relative(PLUGINS, file).split(path.sep)[0]!;
      return [...fs.readFileSync(file, 'utf8').matchAll(/^(import|export)\s+(type\s)?[^;]*?from '(\.[^']+)'|require\('(\.[^']+)'\)/gm)]
        .filter(([, , isType]) => !isType)
        .map(([, , , from, required]) => path.relative(PLUGINS, path.resolve(path.dirname(file), (from ?? required)!)))
        .filter(target => target !== path.join('..', 'src', 'sdk') && ![own, '_lib'].includes(target.split(path.sep)[0]!))
        .map(target => `${path.relative(PLUGINS, file)} imports ${target}`);
    });
    expect(wrong).toEqual([]);
  });

  it('is off on a new install', async () => {
    await rig.start(null, PLUGINS);
    expect(Object.keys(rig.plugins()).sort()).toEqual([...IDS].sort());
    for (const plugin of Object.values(rig.plugins())) expect(plugin).toMatchObject({ bundled: true, status: 'off' });
  });

  it('can be switched twenty times in a game and leaves nothing behind', async () => {
    const { plugins } = await rig.start(allOn, PLUGINS);
    const player = await rig.join();
    rig.servers.hypixel.say(START);
    await wait(100);
    for (const id of IDS) {
      expect(rig.plugins()[id], id).toMatchObject({ status: 'active', errors: [], conflicts: [] });
      const held = plugins.tracesOf(id);
      for (let i = 0; i < 20; i++) {
        plugins.setEnabled(id, false);
        expect(plugins.tracesOf(id), id).toBe(0);
        plugins.setEnabled(id, true);
      }
      expect(plugins.tracesOf(id), id).toBe(held);
    }
    expect(player.ended).toBe(false);
    expect(rig.logged.filter(line => /^(error|warn)/.test(line))).toEqual([]);
  });
});

describe('the BedWars history', () => {
  /** What its dashboard tab was last told to show. */
  const shown = (): unknown => (rig.core as unknown as { plugins: { host: { showTab: { mock: { lastCall: unknown[] } } } } }).plugins.host.showTab.mock.lastCall[1];
  const watch = (): void => { vi.spyOn((rig.core.plugins as unknown as { host: { showTab(id: string, data: unknown): void } }).host, 'showTab'); };

  it('is on the dashboard while nobody plays, and still there after a restart', async () => {
    const config = { bedwars: { hypixelApiKey: 'k', autoWho: false } };
    await rig.start(config, PLUGINS);
    watch();
    const player = await rig.join();
    rig.servers.hypixel.say(START);
    rig.servers.hypixel.say('Alice was killed by Tester.');
    await until(() => chatOf(player).includes('Alice was killed'));
    await rig.leave();
    const games = [expect.objectContaining({ id: 1, result: 'left', kills: 1 })];
    expect(shown()).toEqual({ teams: null, games });

    await rig.restart({}, PLUGINS);
    watch();
    rig.core.plugins.setEnabled('bedwars', false);
    rig.core.plugins.setEnabled('bedwars', true);
    await until(() => rig.plugins()['bedwars']!['status'] === 'waiting');
    expect(shown()).toEqual({ teams: null, games });
    expect(rig.logged.filter(line => /^(error|warn)/.test(line))).toEqual([]);
  });
});

describe('BedWars and the blacklist', () => {
  const config = { bedwars: { hypixelApiKey: 'k', autoWhoDelayMs: 0 }, blacklist: { urchinApiKey: 'k', alerts: { delayMs: 0 } } };
  const names = (player: Player): Record<string, string> => Object.assign({}, ...player.got.filter(p => p.name === 'player_info')
    .flatMap(p => (p.data['data'] as Array<{ UUID?: string; uuid?: string; displayName?: string | null }>)
      .map(row => ({ [(row.UUID ?? row.uuid)!.slice(-1)]: row.displayName ? JSON.parse(row.displayName).text.replace(/§./g, '') : 'as the server wants' }))));

  it('share the names in the tab list, and each takes back only its own part', async () => {
    const { plugins } = await rig.start(config, PLUGINS);
    expect(rig.plugins()).toMatchObject({ bedwars: { enabled: true }, blacklist: { enabled: true } });
    const player = await rig.join();
    const uuid = '43686561-7465-4f5f-8f5f-5f5f5f5f5f5';
    const { hypixel } = rig.servers;
    hypixel.latest.write('player_info', { action: 'add_player', data: ['1', '2'].map((n, i) => ({ UUID: uuid + n, uuid: uuid + n, name: ['Cheater', 'Alice'][i], properties: [], gamemode: 0, ping: 1 })) });
    hypixel.say(START);
    await until(() => hypixel.chats().includes('/who'));
    hypixel.say('ONLINE: Cheater, Alice');
    await until(() => (names(player)['1'] ?? '').includes('FKDR') && (names(player)['2'] ?? '').includes('FKDR'));
    expect(chatOf(player)).toMatch(/Cheater.*FKDR/);

    plugins.setEnabled('blacklist', false);
    await wait(50);
    expect(names(player)).toMatchObject({ 1: expect.stringContaining('FKDR') });
    plugins.setEnabled('bedwars', false);
    await wait(50);
    expect(names(player)).toEqual({ 1: 'as the server wants', 2: 'as the server wants' });
  });

  it('keep the settings of an older config', async () => {
    await rig.start({ ...config, bedwars: { enabled: false, hypixelApiKey: 'k', display: { kdr: true } } }, PLUGINS);
    expect(rig.plugins()).toMatchObject({ bedwars: { enabled: false }, blacklist: { enabled: true } });
    expect(rig.core.configManager.loadPluginConfig('bedwars')).toEqual({ hypixelApiKey: 'k', display: { kdr: true } });
  });

  it('made for Hypixel are not active anywhere else, and the others send nothing there', async () => {
    await rig.start({ ...config, ...allOn, defaultServer: 'other' }, PLUGINS);
    const player = await rig.join();
    const active = () => Object.values(rig.plugins()).filter(plugin => plugin['status'] === 'active').map(plugin => plugin['id']).sort();
    expect(active()).toEqual(['aliases', 'anticheat', 'chatfilter', 'icons', 'namehistory', 'spotify']);
    for (const line of [START, 'ONLINE: Cheater, Alice']) rig.servers.other.say(line);
    type(player, '/proxal bw who');
    await until(() => chatOf(player).includes('BedWars is not active here'));
    await wait(100);
    expect(chatOf(player)).not.toContain('BL Cheater');
    expect(rig.servers.other.chats()).toEqual([]);
    await rig.switchTo('hypixel');
    expect(active()).toEqual([...IDS].sort());
  });
});

// The first and the last version, and those where chat is another packet, or another format.
it.each(['1.8.9', '1.12.2', '1.19.4', '1.21.4', '26.4'])('those for every version work on %s, and the others stay out', async (version) => {
  rig.version = version;
  await rig.start({
    aliases: [{ name: 'hub', command: '/lobby' }], chat: { prefix: '[Proxal]', color: '§7', filters: ['BUY NOW'] }, spotify: { enabled: true },
  }, PLUGINS);
  const player = await rig.join();
  const { hypixel } = rig.servers;
  const active = Object.values(rig.plugins()).filter(plugin => plugin['status'] === 'active').map(plugin => plugin['id']);
  if (version !== '1.8.9') expect(active.sort()).toEqual(['aliases', 'chatfilter', 'icons', 'namehistory', 'spotify']);

  hypixel.say('BUY NOW cheap ranks');
  hypixel.say('hello there');
  await until(() => chatOf(player).includes('hello there'));
  expect(chatOf(player)).not.toContain('BUY NOW');

  typeAs(version, player, '/hub');
  await until(() => hypixel.chats().includes('/lobby'));
  expect(hypixel.chats()).not.toContain('/hub');
  typeAs(version, player, '/proxal plugins');
  await until(() => chatOf(player).includes('Chat filter'));
  expect(hypixel.chats().filter(text => String(text).startsWith('/proxal'))).toEqual([]);

  // The menu has icons as soon as the game has the pack.
  const at = { x: 0, y: 64, z: 0, yaw: 0, pitch: 0 };
  hypixel.latest.write('position', { ...at, dx: 0, dy: 0, dz: 0, flags: version === '26.4' ? {} : 0, teleportId: 1, dismountVehicle: false });
  await until(() => player.got.some(p => p.name === 'position'));
  player.write('position_look', { ...at, onGround: true, flags: { onGround: true, hasHorizontalCollision: false } });
  const offer = () => player.got.find(p => p.name === 'resource_pack_send' || p.name === 'add_resource_pack')?.data;
  await until(() => offer() !== undefined);
  expect((await fetch(String(offer()!['url']))).status).toBe(200);
  const icon = /[\u3400-\u34ff]/;
  expect(chatOf(player)).not.toMatch(icon);
  player.write('resource_pack_receive', { uuid: offer()!['uuid'], hash: offer()!['hash'], result: 0 });
  await until(() => rig.logged.some(line => line.includes('Icon pack loaded')));
  typeAs(version, player, '/proxal');
  await until(() => icon.test(JSON.stringify(player.got.filter(p => /chat/.test(p.name)).map(p => p.data), (_key, value) => (typeof value === 'bigint' ? String(value) : value))));
  expect(rig.logged.filter(line => line.startsWith('error'))).toEqual([]);
});

it('the anticheat has its alerts in a tab of its own', async () => {
  const { plugins } = await rig.start(allOn, PLUGINS);
  plugins.changeSettings('anticheat', { gracePeriodMs: 0, 'checks.FastPlaceA.vl': 1 });
  const player = await rig.join();
  expect(rig.plugins()['anticheat']).toMatchObject({ status: 'active', tab: { title: 'Anticheat' } });
  for (let i = 0; i < 20; i++) {
    player.write('block_place', { location: { x: 0, y: 63, z: 0 }, direction: 1, heldItem: { blockId: -1 }, cursorX: 8, cursorY: 16, cursorZ: 8 });
  }
  const { tabs } = rig.core.dashboard as unknown as { tabs: Map<string, unknown> };
  await until(() => tabs.has('anticheat'));
  expect(tabs.get('anticheat')).toEqual([{ time: expect.any(Number), player: 'Tester', check: 'FastPlaceA', vl: 1 }]);
});
