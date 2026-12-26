import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CoreRig, chatOf } from './helpers/core';
import { FakeServer, Player, until, wait } from './helpers/proxy';

let rig: CoreRig;
beforeEach(() => { rig = new CoreRig(); });
afterEach(() => rig.stop());

const on = (...ids: string[]) => ({ plugins: Object.fromEntries(ids.map(id => [id, { enabled: true }])) });
const type = (player: Player, message: string): void => player.write('chat', { message });
const settled = () => wait(120);
/** The chat that reached a server because of `act`. */
async function reaching(server: FakeServer, act: () => void): Promise<unknown[]> {
  const before = server.chats().length;
  act();
  await settled();
  return server.chats().slice(before);
}

/** One of everything a plugin can register. */
const BUSY = {
  manifest: {
    permissions: ['packets:read', 'packets:modify', 'packets:raw', 'client:send', 'server:auto-commands', 'web'], tab: 'Busy',
    servers: ['*.hypixel.net'], commands: [{ name: 'busy', description: 'd' }, { name: '/busy', description: 'd' }],
  },
  code: `
    onLoad(base) { base.web.on('/busy', (q, r) => r.end('busy')); base.glyphs({ get: n => n === 'x' ? '#' : null, all: () => ({ '#': 'x' }) }); }
    onEnable(api) {
      api.packets.on('s2c', 'chat', e => { if (e.data.message.includes('ping')) api.server.command('/pong'); });
      api.packets.on('c2s', '*', () => {});
      api.packets.onRaw('s2c', () => {});
      api.events.on('chat', () => {}); api.events.on('join', () => {});
      api.commands.on('busy', () => api.ui.chat('busy here')); api.commands.on('/busy', () => api.ui.chat('busy there'));
      api.timers.every(20, () => {}); api.timers.after(60000, () => {});
      api.tasks.run(signal => new Promise(r => signal.addEventListener('abort', r)));
      api.ui.menuEntry({ label: 'Busy', summary: () => 's', command: '/proxal busy' });
      api.ui.actionbar(() => 'bar'); api.ui.tabNames(() => ({ suffix: 'S' })); api.services.provide({});
      api.dashboard.show({ n: 1 });
    }`,
  files: { 'dashboard/tab.js': 'export default () => () => {}' },
};

describe('without plugins', () => {
  it('connects, and sends the server nothing but what the player does', async () => {
    await rig.start();
    const player = await rig.join();
    rig.servers.hypixel.say('ONLINE: Alice, Tester');
    type(player, '/hub');
    await settled();
    await rig.switchTo('other');
    rig.servers.other.say("You have joined Alice's party!");
    type(player, 'hello');
    type(player, '/proxal help');
    await settled();
    expect(rig.servers.hypixel.chats()).toEqual(['/hub']);
    expect(rig.servers.other.chats()).toEqual(['hello']);
    for (const server of Object.values(rig.servers)) expect(server.received.map(p => p.name).filter(name => !['chat', 'custom_payload', 'keep_alive', 'settings', 'position', 'position_look', 'flying', 'look'].includes(name))).toEqual([]);
    expect(chatOf(player)).toContain("You have joined Alice's party!");
  });
});

describe('switching', () => {
  it('leaves nothing behind and doubles nothing, twenty times over', async () => {
    rig.plugin('busy', BUSY.manifest, BUSY.code, BUSY.files);
    const { plugins } = await rig.start(on('busy'));
    const player = await rig.join();
    await settled();
    const held = plugins.tracesOf('busy');
    expect(held).toBeGreaterThan(10);

    for (let i = 0; i < 20; i++) {
      plugins.setEnabled('busy', false);
      expect(plugins.tracesOf('busy')).toBe(0);
      plugins.setEnabled('busy', true);
      expect(plugins.tracesOf('busy')).toBe(held);
    }
    expect(await reaching(rig.servers.hypixel, () => rig.servers.hypixel.say('ping'))).toEqual(['/pong']);
    type(player, '/proxal busy');
    await until(() => chatOf(player).includes('busy here'));
    expect(chatOf(player).split('busy here')).toHaveLength(2);
    expect((await fetch(`http://127.0.0.1:${rig.port}/busy`)).status).toBe(200);
    expect(player.ended).toBe(false);

    plugins.setEnabled('busy', false);
    expect(await reaching(rig.servers.hypixel, () => { rig.servers.hypixel.say('ping'); type(player, '/busy'); })).toEqual(['/busy']);
    expect((await fetch(`http://127.0.0.1:${rig.port}/busy`)).status).toBe(404);
    expect(rig.plugins()['busy']).toMatchObject({ status: 'off', tab: null });
    expect(plugins.menuEntries()).toEqual([]);
    expect(plugins.allGlyphs()).toEqual({});
    expect(rig.logged.filter(line => line.startsWith('error'))).toEqual([]);
  });

  it('survives a restart, and a new plugin starts off', async () => {
    rig.plugin('one', {}, '');
    rig.plugin('two', {}, '');
    await rig.start();
    expect(rig.plugins()['one']).toMatchObject({ enabled: false, status: 'off' });
    rig.core.plugins.setEnabled('one', true);
    await rig.restart();
    expect(rig.plugins()).toMatchObject({ one: { enabled: true, reason: 'nobody is playing' }, two: { enabled: false } });
  });

  it('tells a plugin about its life in order', async () => {
    rig.plugin('life', { servers: ['*.hypixel.net'] }, `
      onLoad(b) { this.log = m => b.logger.info(m); this.log('load'); } onUnload() { this.log('unload'); } onDisable() { this.log('disable'); }
      onEnable(api) { this.log('enable'); for (const e of ['join', 'disconnect', 'serverChange']) api.events.on(e, d => this.log(e + ' ' + (d.to ?? d.server ?? ''))); }`);
    await rig.start(on('life'));
    const life = () => rig.logged.filter(line => line.includes('[life]')).map(line => line.replace('info [life] ', '').trim());
    expect(life()).toEqual(['load']);
    await rig.join();
    await rig.switchTo('hypixel');
    await rig.switchTo('other');
    await rig.switchTo('hypixel');
    await rig.leave();
    rig.core.plugins.setEnabled('life', false);
    await settled();
    expect(life()).toEqual([
      'load', 'enable', 'join hypixel', 'serverChange hypixel', 'join hypixel', 'disable', 'enable', 'join hypixel', 'disconnect', 'disable', 'unload',
    ]);
  });

  it('works from the game, by the command of the plugin and by the list', async () => {
    rig.plugin('busy', BUSY.manifest, BUSY.code, BUSY.files);
    await rig.start();
    const player = await rig.join();
    type(player, '/proxal busy');
    await until(() => chatOf(player).includes('is switched off'));
    type(player, '/proxal busy on');
    await until(() => rig.plugins()['busy']!['status'] === 'active');
    type(player, '/proxal plugins busy off');
    await until(() => rig.plugins()['busy']!['status'] === 'off');
    expect(rig.servers.hypixel.chats()).toEqual([]);
  });
});

describe('a plugin bound to a server', () => {
  const eager = `
    onEnable(api) {
      const go = m => { api.server.command('/' + m); try { api.server.send('held_item_slot', { slotId: 3 }); } catch {} };
      go('start');
      api.packets.on('s2c', 'chat', () => go('chat'));
      api.timers.every(10, () => go('timer'));
      // An answer from the web that takes its time, and does not care for the signal.
      globalThis.answerLate = () => { go('late'); api.client.send('chat', { message: '{"text":"late"}', position: 0 }); };
    }`;
  const manifest = { servers: ['*.hypixel.net'], permissions: ['packets:read', 'client:send', 'server:send', 'server:auto-commands'] };

  it('sends nothing at all to another one, not even what was under way', async () => {
    rig.plugin('eager', manifest, eager);
    // Slow enough that commands are still waiting when the player leaves.
    await rig.start({ ...on('eager'), outgoing: { enabled: true, minGapMs: 200, jitterMs: 0, burst: 1, dedupeWindowMs: 0, maxQueue: 12 } });
    const player = await rig.join();
    await until(() => rig.servers.hypixel.chats().length > 0);
    await rig.switchTo('other');
    (globalThis as unknown as { answerLate(): void }).answerLate();
    for (let i = 0; i < 5; i++) rig.servers.other.say('Bed Wars');
    await wait(500);
    expect(rig.servers.other.chats()).toEqual([]);
    expect(rig.servers.other.received.map(p => p.name)).not.toContain('held_item_slot');
    expect(chatOf(player)).not.toContain('late');
    expect(rig.plugins()['eager']).toMatchObject({ status: 'waiting', reason: 'it only runs on *.hypixel.net' });

    const { length } = rig.servers.hypixel.chats();
    await rig.switchTo('hypixel');
    await until(() => rig.servers.hypixel.chats().length > length);
  });

  it('is never started on a login to another one', async () => {
    rig.plugin('eager', manifest, eager);
    await rig.start({ ...on('eager'), defaultServer: 'other' });
    await rig.join();
    await wait(200);
    expect(rig.servers.other.chats()).toEqual([]);
    expect(rig.core.plugins.tracesOf('eager')).toBe(0);
  });

  it('stays there whatever an older config says', async () => {
    rig.plugin('eager', manifest, eager);
    await rig.start({ plugins: { eager: { enabled: true, servers: ['*'], commandServers: ['*'] } }, defaultServer: 'other' });
    await rig.join();
    await wait(200);
    expect(rig.servers.other.chats()).toEqual([]);
    expect(rig.plugins()['eager']).toMatchObject({ status: 'waiting', servers: ['*.hypixel.net'], commandServers: ['*.hypixel.net'] });
  });

  it('that runs everywhere still only sends commands where it may', async () => {
    rig.plugin('half', { servers: ['*'], commandServers: ['*.hypixel.net'], permissions: ['packets:read', 'client:send', 'server:auto-commands'] },
      `onEnable(api) { api.packets.on('s2c', 'chat', () => { api.ui.chat('sent: ' + api.server.command('/x')); }); }`);
    await rig.start({ ...on('half'), defaultServer: 'other' });
    const player = await rig.join();
    expect(await reaching(rig.servers.other, () => rig.servers.other.say('hi'))).toEqual([]);
    expect(chatOf(player)).toContain('sent: false');
    await rig.switchTo('hypixel');
    expect(await reaching(rig.servers.hypixel, () => rig.servers.hypixel.say('hi'))).toEqual(['/x']);
  });

  it('is only started on the versions it is for', async () => {
    rig.plugin('new', { minecraftVersions: ['1.21'] }, `onEnable() { throw new Error('no'); }`);
    await rig.start(on('new'));
    await rig.join();
    expect(rig.plugins()['new']).toMatchObject({ status: 'waiting', reason: 'it only runs on Minecraft 1.21, and this is 1.8.9', errors: [] });
  });
});

describe('a plugin with errors', () => {
  it('is switched off after five of them, and says why after a restart', async () => {
    rig.plugin('bad', { permissions: ['packets:read'] }, `onEnable(api) { api.packets.on('s2c', 'chat', () => { throw new Error('oh no'); }); }`);
    rig.plugin('good', { permissions: ['packets:read', 'client:send'] }, `onEnable(api) { api.packets.on('s2c', 'chat', e => { if (e.data.message.includes('n4')) api.ui.chat('good is fine'); }); }`);
    await rig.start(on('bad', 'good'));
    const player = await rig.join();
    for (let i = 0; i < 5; i++) rig.servers.hypixel.say(`n${i}`);
    await until(() => rig.plugins()['bad']!['status'] === 'off');
    await until(() => chatOf(player).includes('good is fine'));
    expect(chatOf(player)).toContain('n4');
    expect(rig.core.plugins.tracesOf('bad')).toBe(0);
    await rig.restart();
    expect(rig.plugins()['bad']).toMatchObject({ enabled: false, reason: expect.stringContaining('oh no') });
    rig.core.plugins.setEnabled('bad', true);
    expect(rig.plugins()['bad']!['reason']).toBe('nobody is playing');
  });

  it.each([
    ['does not load', `constructor() { throw new Error('boom'); }`],
    ['fails in onLoad', `onLoad() { throw new Error('boom'); }`],
    ['fails in onLoad later on', `async onLoad() { await 1; throw new Error('boom'); }`],
    ['fails in onEnable', `onEnable(api) { api.timers.every(5, () => {}); throw new Error('boom'); }`],
  ])('that %s is not left half started', async (_what, code) => {
    rig.plugin('bad', {}, code);
    await rig.start(on('bad'));
    await rig.join();
    await settled();
    expect(rig.plugins()['bad']).toMatchObject({ status: 'broken', reason: expect.stringContaining('boom') });
    expect(rig.core.plugins.tracesOf('bad')).toBe(0);
  });

  it('that never finishes holds no packet for longer than a second', async () => {
    rig.plugin('slow', { permissions: ['packets:read'] }, `onEnable(api) { api.packets.on('s2c', 'chat', () => new Promise(() => {})); }`);
    await rig.start(on('slow'));
    const player = await rig.join();
    rig.servers.hypixel.say('still there');
    await until(() => chatOf(player).includes('still there'), 2500);
    expect(rig.plugins()['slow']!['errors']).toMatchObject([{ message: expect.stringContaining('1000 ms') }]);
  });

  it('that builds a broken packet costs the player nothing', async () => {
    rig.plugin('broken', { permissions: ['packets:read', 'packets:raw', 'client:send', 'server:send'] }, `
      onEnable(api) {
        // Not before the player is in the world: until then nothing is sent, broken or not.
        const go = f => api.packets.on('s2c', 'position', () => { api.timers.after(1, f); });
        go(() => api.client.send('chat', { message: 5 })); go(() => api.client.send('nonsense', {}));
        go(() => api.client.sendRaw(Buffer.from([0xff, 0xff]))); go(() => api.server.sendRaw(Buffer.from([0x01, 0x01, 0x61])));
      }`);
    await rig.start(on('broken'));
    const player = await rig.join();
    await until(() => (rig.plugins()['broken']!['errors'] as unknown[]).length >= 4);
    rig.servers.hypixel.say('still there');
    await until(() => chatOf(player).includes('still there'));
    expect(rig.plugins()['broken']!['errors']).toHaveLength(4);
    expect(rig.servers.hypixel.chats()).toEqual([]);
  });
});

describe('the list', () => {
  it('says why a plugin cannot be loaded, and runs none of its code', async () => {
    const boom = 'throw new Error("must not run");';
    rig.plugin('future', { apiVersion: 99 }, '', { 'index.js': boom });
    rig.plugin('spam', { permissions: ['server:auto-commands'] }, '', { 'index.js': boom });
    rig.plugin('alone', { dependencies: ['missing'] }, '', { 'index.js': boom });
    rig.plugin('chicken', { dependencies: ['egg'] }, '');
    rig.plugin('egg', { dependencies: ['chicken'] }, '');
    rig.plugin('schema', {}, '', { 'config.schema.json': [{ key: 'a', type: 'number', default: 'x', label: 'A' }] });
    fs.mkdirSync(path.join(rig.own, 'empty'));
    fs.writeFileSync(path.join(rig.own, 'old.js'), boom);
    await rig.start(on('future', 'spam', 'alone', 'chicken', 'egg', 'schema'));
    const reasons = Object.fromEntries(rig.core.plugins.list().map(p => [p['name'], p['reason'] as string]));
    expect(reasons['future']).toContain('plugin API 99');
    expect(reasons['spam']).toContain('commandServers');
    expect(reasons['alone']).toContain('missing, which is not there');
    expect(reasons['chicken']).toContain('need each other');
    expect(reasons['schema']).toContain('has to be a number');
    expect(reasons['empty']).toContain('manifest.json is missing');
    expect(reasons['old.js']).toContain('single files are no longer loaded');
    expect(rig.core.plugins.list().every(p => p['status'] === 'broken')).toBe(true);
  });

  it('gives an id that is there twice to the bundled plugin, and shows the other', async () => {
    rig.plugin('twin', { name: 'Bundled' }, '', {}, rig.bundled);
    rig.plugin('twin', { name: 'Own' }, '');
    await rig.start();
    expect(rig.plugins()['twin']).toMatchObject({ name: 'Bundled', bundled: true });
    expect(rig.core.plugins.list().find(p => p['id'] !== 'twin')).toMatchObject({ status: 'broken', reason: expect.stringContaining('already is a bundled plugin') });
  });
});

describe('packets', () => {
  it('go through plugins by priority and then id, and end at the one that blocks them', async () => {
    const note = (extra = '', priority = '') => `onEnable(api) { api.packets.on('s2c', 'chat', e => { if (!e.data.message.includes('go')) return; api.logger.info('saw ' + e.data.message); ${extra} }${priority}); }`;
    const may = { permissions: ['packets:read', 'packets:modify'] };
    rig.plugin('c', may, note(`e.data.message = e.data.message.replace('go', 'go c');`));
    rig.plugin('b', may, note(`if (e.data.message.includes('stop')) e.cancel();`));
    rig.plugin('late', may, note('', ', 5'));
    rig.plugin('first', may, note(`e.data.message = e.data.message.replace('go', 'go first');`, ', -5'));
    const { plugins } = await rig.start(on('c', 'b', 'late', 'first'));
    const player = await rig.join();
    const saw = () => rig.logged.splice(0).flatMap(line => /\[(\w+)\] saw .*"text":"([^"]*)"/.exec(line)?.slice(1).join(': ') ?? []);
    saw();
    plugins.setEnabled('b', false);
    plugins.setEnabled('b', true);
    rig.servers.hypixel.say('go');
    await until(() => chatOf(player).includes('go c first'));
    expect(saw()).toEqual(['first: go', 'b: go first', 'c: go first', 'late: go c first']);
    rig.servers.hypixel.say('go stop');
    await settled();
    expect(saw()).toEqual(['first: go stop', 'b: go first stop']);
    expect(chatOf(player)).not.toContain('stop');
  });

  it('cannot be changed, blocked or sent without the permission for it', async () => {
    rig.plugin('peek', { permissions: ['packets:read'] }, `
      onEnable(api) {
        api.packets.on('s2c', 'chat', e => { try { e.data.message = 'x'; } catch {} try { e.cancel(); } catch (err) { api.logger.info(err.message); } });
        for (const f of [() => api.client.send('chat', {}), () => api.server.send('chat', { message: '/x' }), () => api.server.send('flying', {}), () => api.packets.onRaw('s2c', () => {}), () => api.web.on('/x', () => {})])
          try { f(); api.logger.info('WAS ALLOWED'); } catch (err) { api.logger.info(err.message); }
      }`);
    await rig.start(on('peek'));
    const player = await rig.join();
    rig.servers.hypixel.say('unchanged');
    await until(() => chatOf(player).includes('unchanged'));
    const log = rig.logged.join('\n');
    for (const permission of ['packets:modify', 'client:send', 'server:commands', 'server:send', 'packets:raw', 'web']) expect(log).toContain(`permission ${permission}`);
    expect(log).not.toContain('WAS ALLOWED');
    expect(rig.servers.hypixel.chats()).toEqual([]);
  });

  it('can be read, replaced and blocked as bytes', async () => {
    rig.plugin('raw', { permissions: ['packets:raw', 'client:send'] }, `
      onEnable(api) {
        api.packets.onRaw('s2c', p => {
          if (p.name !== 'chat') return;
          if (p.buffer.includes('drop')) p.cancel();
          if (p.buffer.includes('AAAA')) { p.buffer = Buffer.from(p.buffer.toString('latin1').replace('AAAA', 'BBBB'), 'latin1'); }
          if (p.buffer.includes('twice')) api.client.sendRaw(p.buffer);
        });
      }`);
    await rig.start(on('raw'));
    const player = await rig.join();
    for (const text of ['drop this', 'AAAA', 'twice']) rig.servers.hypixel.say(text);
    await until(() => chatOf(player).split('twice').length === 3);
    expect(chatOf(player)).toContain('BBBB');
    expect(chatOf(player)).not.toMatch(/drop|AAAA/);
  });
});

describe('commands', () => {
  it('may be sent in answer to the player with the smaller permission, and not otherwise', async () => {
    rig.plugin('polite', { permissions: ['client:send', 'server:commands'], commands: [{ name: 'hi', description: 'd' }] }, `
      onEnable(api) {
        api.commands.on('hi', async args => { await 1; api.server.command('/say ' + args.join(' ')); });
        api.timers.after(1, () => api.server.command('/spam'));
      }`);
    await rig.start(on('polite'));
    const player = await rig.join();
    expect(await reaching(rig.servers.hypixel, () => type(player, '/proxal hi a b'))).toEqual(['/say a b']);
    expect(rig.plugins()['polite']!['errors']).toMatchObject([{ message: expect.stringContaining('only send a command when the player types one') }]);
  });

  it('with the same name go to the smaller id that is on, and the other has a long name', async () => {
    const same = (id: string) => rig.plugin(id, { permissions: ['client:send'], commands: [{ name: 'same', aliases: ['s'], description: 'd' }, { name: 'help', description: 'd' }] },
      `onEnable(api) { api.commands.on('same', () => api.ui.chat('from ${id}')); }`);
    ['bb', 'aa'].forEach(same);
    const { plugins } = await rig.start(on('aa', 'bb'));
    const player = await rig.join();
    for (const [line, answer] of [['/proxal same', 'from aa'], ['/proxal s', 'from aa'], ['/proxal bb:same', 'from bb'], ['/proxal help', 'Show this help']] as const) {
      player.got.length = 0;
      type(player, line);
      await until(() => chatOf(player).includes(answer));
    }
    expect(rig.plugins()['aa']!['conflicts']).toEqual([expect.stringContaining('/proxal help belongs to Proxal itself')]);
    expect(rig.plugins()['bb']!['conflicts']).toEqual(expect.arrayContaining([expect.stringContaining('/proxal same belongs to aa')]));
    plugins.setEnabled('aa', false);
    player.got.length = 0;
    type(player, '/proxal same');
    await until(() => chatOf(player).includes('from bb'));
  });

  it('answer with what went wrong, and say why a plugin does not answer', async () => {
    rig.plugin('oops', { servers: ['*.hypixel.net'], permissions: ['client:send'], commands: [{ name: 'oops', description: 'd' }] },
      `onEnable(api) { api.commands.on('oops', () => { throw new Error('went wrong'); }); }`);
    await rig.start(on('oops'));
    const player = await rig.join();
    type(player, '/proxal oops');
    await until(() => chatOf(player).includes('/proxal oops failed: went wrong'));
    await rig.switchTo('other');
    type(player, '/proxal oops');
    await until(() => chatOf(player).includes('only runs on *.hypixel.net. You are on other'));
  });

  it('starting with a slash go to the server while the plugin is not active, or when it leaves them', async () => {
    rig.plugin('slash', { servers: ['*.hypixel.net'], permissions: ['client:send'], commands: [{ name: '/mine', description: 'd' }] },
      `onEnable(api) { api.commands.on('/mine', args => args[0] === 'yours' ? false : api.ui.chat('mine!')); }`);
    await rig.start(on('slash'));
    const player = await rig.join();
    expect(await reaching(rig.servers.hypixel, () => ['/mine', '/MINE', '/mine yours', '/mines'].forEach(m => type(player, m)))).toEqual(['/mine yours', '/mines']);
    await rig.switchTo('other');
    expect(await reaching(rig.servers.other, () => type(player, '/mine'))).toEqual(['/mine']);
  });
});

describe('settings', () => {
  const schema = [
    { key: 'amount', type: 'number', default: 3, min: 1, max: 9, label: 'Amount' },
    { key: 'nested.word', type: 'text', default: 'hi', label: 'Word' },
    { key: 'key', type: 'secret', default: '', label: 'Key', env: 'PROXAL_TEST_KEY' },
  ];
  const code = `onEnable(api) { api.events.on('configChange', () => api.logger.info('now ' + JSON.stringify(api.config.values))); }`;
  afterEach(() => { delete process.env['PROXAL_TEST_KEY']; });

  it('are checked, kept over a restart, and a secret never leaves Proxal', async () => {
    rig.plugin('set', {}, code, { 'config.schema.json': schema });
    const { plugins } = await rig.start(on('set'));
    await rig.join();
    expect(() => plugins.changeSettings('set', { 'nested.word': 'x', amount: 10 })).toThrow('Amount may be 9 at most');
    expect(() => plugins.changeSettings('set', { constructor: 1 })).toThrow('no setting');
    plugins.changeSettings('set', { amount: 5, key: 'SECRET' });
    expect(rig.logged.join('\n')).toContain('now {"amount":5,"nested":{"word":"hi"},"key":"SECRET"}');
    await rig.restart();
    const settings = rig.plugins()['set']!['settings'] as Array<{ key: string; value: unknown }>;
    expect(settings.map(s => [s.key, s.value])).toEqual([['amount', 5], ['nested.word', 'hi'], ['key', true]]);
    expect(JSON.stringify(rig.core.plugins.list())).not.toContain('SECRET');
  });

  it('take a value from the environment without ever writing it down', async () => {
    process.env['PROXAL_TEST_KEY'] = 'FROM-ENV';
    rig.plugin('set', {}, code, { 'config.schema.json': schema });
    fs.mkdirSync(path.join(rig.dir, 'config'));
    fs.writeFileSync(path.join(rig.dir, 'config', 'set.json'), JSON.stringify({ key: 'saved', other: 1 }));
    const { plugins } = await rig.start(on('set'));
    await rig.join();
    plugins.changeSettings('set', { amount: 7 });
    expect(rig.logged.join('\n')).toContain('FROM-ENV');
    expect(() => plugins.changeSettings('set', { key: 'x' })).toThrow('set by PROXAL_TEST_KEY');
    expect(JSON.parse(fs.readFileSync(path.join(rig.dir, 'config', 'set.json'), 'utf8'))).toEqual({ key: 'saved', other: 1, amount: 7, nested: { word: 'hi' } });
  });

  it('are taken over from before the features were plugins, once and only then', async () => {
    const migrate = `module.exports.default = (old, read) => ({ enabled: old.thing?.enabled ?? true, settings: { amount: old.thing?.amount ?? 4, word: read('extra').word } });`;
    rig.plugin('thing', {}, '', { 'config.schema.json': schema, 'migrate.js': migrate }, rig.bundled);
    fs.mkdirSync(path.join(rig.dir, 'config'));
    fs.writeFileSync(path.join(rig.dir, 'config', 'extra.json'), '{"word":"w"}');
    await rig.start({ thing: { enabled: true, amount: 8 } });
    expect(rig.plugins()['thing']).toMatchObject({ enabled: true });
    const file = path.join(rig.dir, 'config', 'thing.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ amount: 8, word: 'w' });
    expect(JSON.parse(fs.readFileSync(path.join(rig.dir, 'config.json'), 'utf8'))).toMatchObject({ thing: { amount: 8 }, plugins: { thing: { enabled: true } } });

    rig.core.plugins.setEnabled('thing', false);
    rig.core.plugins.changeSettings('thing', { amount: 2 });
    await rig.restart();
    expect(rig.plugins()['thing']).toMatchObject({ enabled: false });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ amount: 2 });
  });
});

describe('plugins with each other', () => {
  it('start after what they need, and stop with it', async () => {
    rig.plugin('base', { servers: ['*.hypixel.net'] }, `onEnable(api) { api.services.provide({ add: (a, b) => a + b }); }`);
    rig.plugin('above', { dependencies: ['base'], optionalDependencies: ['extra'], permissions: ['client:send'], commands: [{ name: 'sum', description: 'd' }] },
      `onEnable(api) { api.logger.info('sum ' + api.services.get('base').add(1, 2) + ' ' + api.services.get('extra')); }`);
    const { plugins } = await rig.start(on('base', 'above'));
    await rig.join();
    expect(rig.logged.join('\n')).toContain('sum 3 null');
    plugins.setEnabled('base', false);
    expect(rig.plugins()['above']).toMatchObject({ status: 'waiting', reason: 'it needs base, which is not active' });
    plugins.setEnabled('base', true);
    expect(rig.plugins()['above']!['status']).toBe('active');
  });

  it('hear the events of others, and the event stream does as well', async () => {
    rig.plugin('says', {}, `onEnable(api) { api.timers.after(5, () => api.events.emit('found', { what: 'it' })); try { api.events.emit('chat', {}); } catch (e) { api.logger.info(e.message); } }`);
    rig.plugin('hears', {}, `onEnable(api) { api.events.on('found', e => api.logger.info('heard ' + e.what)); }`);
    await rig.start(on('says', 'hears'));
    await rig.join();
    await until(() => rig.logged.some(line => line.includes('heard it')));
    expect(rig.events).toContainEqual({ type: 'found', what: 'it' });
    expect(rig.logged.join('\n')).toContain('only Proxal itself raises the event chat');
  });
});

describe('reloading', () => {
  it('runs the new code without a new connection, and keeps settings', async () => {
    const say = (word: string) => rig.plugin('fresh', { permissions: ['client:send'] }, `onEnable(api) { api.ui.chat(require('./word.js')); }`, { 'word.js': `module.exports = '${word}';` });
    say('old');
    const { plugins } = await rig.start(on('fresh'));
    const player = await rig.join();
    await until(() => chatOf(player).includes('old'));
    say('new');
    await plugins.reload('fresh');
    await until(() => chatOf(player).includes('new'));
    expect(player.ended).toBe(false);

    fs.writeFileSync(path.join(rig.own, 'fresh', 'manifest.json'), '{ broken');
    await expect(plugins.reload('fresh')).rejects.toThrow();
    expect(rig.plugins()['fresh']!['status']).toBe('broken');
    await expect(plugins.reload('../x')).rejects.toThrow('no plugin');
    rig.plugin('added', {}, '');
    await plugins.reloadAll().catch(() => {});
    expect(Object.keys(rig.plugins())).toContain('added');
  });
});
