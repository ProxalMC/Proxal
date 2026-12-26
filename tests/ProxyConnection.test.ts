import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import { LOGIN, Peer, ProxyRig, texts, until, wait } from './helpers/proxy';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

describe('offline mode', () => {
  it('refuses a name that would point the auth cache outside its folder', async () => {
    const { a } = await rig.start(undefined, { offline: true });
    const player = rig.join('..');
    await until(() => player.kickedWith !== null);
    expect(player.kickedWith).toContain('Invalid username');
    expect(a!.clients).toHaveLength(0);

    (rig.proxy as unknown as { currentUsername: string }).currentUsername = '..';
    rig.proxy.triggerReauth();
    expect(fs.existsSync(rig.proxalDir)).toBe(true);
  });

  it('logs in upstream without Microsoft', async () => {
    const { a } = await rig.start(undefined, { offline: true });
    await rig.joinGame();
    expect(rig.upstreamOptions[0]).toMatchObject({ auth: 'offline', username: 'Tester' });
    expect(a!.latest.username).toBe('Tester');
  });
});

describe('relay', () => {
  it('sends each client packet once, however often the server was switched', async () => {
    const { a, b } = await rig.start();
    const player = await rig.joinGame();
    for (const name of ['b', 'a', 'b']) await rig.switcher.switchTo(name);
    player.write('chat', { message: 'once' });
    await until(() => b!.chats().length > 0);
    await wait(50);
    expect([...a!.chats(), ...b!.chats()]).toEqual(['once']);
  });

  it('keeps the packets that arrive in the same read as the login', async () => {
    await rig.start({ a: (c) => {
      c.socket.cork();
      c.write('login', LOGIN);
      for (let i = 0; i < 6; i++) c.write('chat', { message: `{"text":"m${i}"}`, position: 0 });
      setTimeout(() => c.socket.uncork(), 20);
    } });
    const player = await rig.joinGame();
    await wait(50);
    expect(texts(player)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
    expect(player.got.map(p => p.name).indexOf('login')).toBeLessThan(player.got.map(p => p.name).indexOf('chat'));
  });

  it('does not compress for a client on this computer', async () => {
    const { a } = await rig.start();
    const player = await rig.joinGame();
    const text = 'x'.repeat(20_000);
    const before = player.socket.bytesRead;
    a!.say(text);
    await until(() => texts(player).includes(text));
    expect(player.socket.bytesRead - before).toBeGreaterThan(20_000);

    player.write('custom_payload', { channel: 'big', data: Buffer.alloc(5000, 1) });
    await until(() => a!.received.some(p => p.name === 'custom_payload' && (p.data['data'] as Buffer).length === 5000));
  });

  it('shows the login to the modules', async () => {
    await rig.start();
    await rig.joinGame();
    expect(rig.tracker.state.player.entityId).toBe(LOGIN.entityId);
  });
});

describe('keep-alives', () => {
  it('answers the server\'s own, and only those', async () => {
    const { a } = await rig.start();
    const player = await rig.joinGame();
    player.write('keep_alive', { keepAliveId: 999 }); // as if answering Proxal's own ping
    a!.latest.write('keep_alive', { keepAliveId: 5 });
    await until(() => a!.received.some(p => p.name === 'keep_alive'));
    await wait(50);
    expect(a!.received.filter(p => p.name === 'keep_alive').map(p => p.data['keepAliveId'])).toEqual([5]);
  });
});

describe('losing and leaving servers', () => {
  it.each([
    ['refuses', null],
    ['accepts', undefined],
  ])('survives a player quitting during sign-in when the server then %s', async (_what, onLogin) => {
    const uncaught: unknown[] = [];
    const listener = (err: unknown) => { uncaught.push(err); };
    process.on('uncaughtException', listener);
    const { a } = await rig.start({ a: onLogin }, {
      // A Microsoft sign-in that only finishes, and only then connects, after the player has gone.
      connect: () => ({ auth: (c: { username: string }, o: { connect(c: unknown): void }) => { c.username = 'Tester'; setTimeout(() => o.connect(c), 200); } }),
    });
    const player = rig.join();
    await until(() => rig.eventTypes().includes('connect'));
    player.end('');
    await wait(400);
    process.off('uncaughtException', listener);
    expect(uncaught).toEqual([]);
    expect(a?.clients ?? []).toHaveLength(0);
  });

  it('reports one lost connection, and no disconnect, when a reset is followed by a reconnect', async () => {
    const { a } = await rig.start();
    const player = await rig.joinGame();
    rig.events.length = 0;
    a!.latest.socket.resetAndDestroy();
    await until(() => a!.clients.length === 2);
    await wait(100);
    expect(rig.eventTypes()).toEqual(['connecting']);
    expect(texts(player).filter(t => t.includes('Reconnecting'))).toHaveLength(1);
  });

  it('closes a connection it gave up on over a protocol error', async () => {
    const { a } = await rig.start();
    const player = await rig.joinGame();
    (rig.proxy as unknown as { upstream: { emit(e: string, err: Error): void } }).upstream.emit('error', new Error('bad packet'));
    await until(() => a!.clients.length === 2);
    await until(() => a!.clients[0]!.ended);
    a!.say('hello');
    await until(() => texts(player).includes('hello'));
  });

  it('goes back to the server that dropped the player, not the default', async () => {
    const { a, b } = await rig.start();
    await rig.joinGame();
    await rig.switcher.switchTo('b');
    b!.latest.socket.destroy();
    await until(() => b!.clients.length === 2);
    expect(a!.clients).toHaveLength(1);
    expect(rig.proxy.getServerName()).toBe('b');
  });

  it('forgets a pending reconnect when the player switches', async () => {
    const { a, b } = await rig.start();
    await rig.joinGame();
    a!.latest.socket.destroy();
    await until(() => !rig.proxy['isBridging'] && a!.latest.ended);
    await rig.switcher.switchTo('b');
    await wait(400);
    expect(a!.clients).toHaveLength(1);
    expect(b!.latest.ended).toBe(false);
    expect(rig.proxy.getServerName()).toBe('b');
  });

  it('returns to the previous server when a switch fails', async () => {
    const { a, b } = await rig.start({ a: undefined, b: undefined, dead: null });
    const player = await rig.joinGame();
    await rig.switcher.switchTo('b');
    await expect(rig.switcher.switchTo('dead')).rejects.toThrow('ECONNREFUSED');
    await until(() => b!.clients.length === 2);
    b!.say('welcome back');
    await until(() => texts(player).includes('welcome back'));
    expect(a!.clients).toHaveLength(1);
  });

  it('can switch again after the player quit in the middle of a switch', async () => {
    const { a } = await rig.start({ a: undefined, slow: () => {} });
    const first = await rig.joinGame();
    const pending = rig.switcher.switchTo('slow');
    pending.catch(() => {});
    await wait(50);
    first.end('');
    await expect(pending).rejects.toThrow('abandoned');
    await rig.joinGame();
    await rig.switcher.switchTo('a');
    expect(a!.latest.ended).toBe(false);
  });

  it('still hears /proxal, and nothing else, once every retry has failed', async () => {
    const { a, b } = await rig.start();
    const player = await rig.joinGame();
    const heard: unknown[] = [];
    rig.bus.on('c2s', 'chat', (e) => { heard.push((e.data as { message: string }).message); e.cancel(); });
    a!.close();
    await until(() => rig.eventTypes().includes('disconnect'));
    player.write('chat', { message: 'hello?' });
    player.write('chat', { message: '/proxal server b' });
    await until(() => heard.length > 0);
    expect(heard).toEqual(['/proxal server b']);
    await rig.switcher.switchTo('b');
    b!.say('hi');
    await until(() => texts(player).includes('hi'));
  });
});

describe('a second client', () => {
  it('is turned away under another name, leaving the first session alone', async () => {
    rig.whitelist = [{ name: 'Tester' }, { name: 'Other' }];
    const { a } = await rig.start();
    const first = await rig.joinGame();
    const second = rig.join('Other');
    await until(() => second.kickedWith !== null);
    expect(second.kickedWith).toContain('already in use by Tester');
    a!.say('for the first');
    await until(() => texts(first).includes('for the first'));
    expect(second.got.some(p => p.name === 'login')).toBe(false);
    expect(a!.clients).toHaveLength(1);
  });

  it('is not refused over a first one that never got a server', async () => {
    rig.whitelist = [{ name: 'First' }, { name: 'Second' }];
    await rig.start();
    rig.config.servers = [];
    const first = rig.join('First');
    await until(() => first.kickedWith !== null && first.ended);
    const second = rig.join('Second');
    await until(() => second.kickedWith !== null);
    expect(second.kickedWith).toContain('No servers configured');
  });

  it('takes over under the same name, with a connection of its own', async () => {
    const { a } = await rig.start();
    const first = await rig.joinGame();
    const second = await rig.joinGame();
    await until(() => first.kickedWith !== null && a!.clients[0]!.ended);
    a!.say('for the second');
    await until(() => texts(second).includes('for the second'));
    first.end('');
    await wait(50);
    expect(a!.latest.ended).toBe(false);
  });
});

describe('state left over from the previous server', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const populate = (c: Peer) => {
    c.write('login', LOGIN);
    c.write('player_info', { action: 'add_player', data: [{ uuid, name: 'OldGuy', properties: [], gamemode: 0, ping: 1 }] });
    c.write('scoreboard_team', { team: 'red', mode: 0, name: 'red', prefix: '', suffix: '', friendlyFire: 0, nameTagVisibility: 'always', color: 1, players: ['OldGuy'] });
    c.write('entity_destroy', { entityIds: [] });
  };

  it.each(['switch', 'reconnect'])('is gone after a %s, from the client\'s tab list too', async (how) => {
    let logins = 0;
    const { a, b } = await rig.start({ a: c => (logins++ === 0 ? populate(c) : c.write('login', LOGIN)), b: undefined });
    const player = await rig.joinGame();
    const { teams, tabList } = rig.tracker.state;
    await until(() => teams.size === 1 && tabList.size === 1);

    if (how === 'switch') await rig.switcher.switchTo('b');
    else a!.latest.socket.destroy();
    await until(() => [...a!.clients, ...b!.clients].length === 2 && rig.tracker.state.player.entityId === LOGIN.entityId);

    expect([teams.size, tabList.size]).toEqual([0, 0]);
    await until(() => player.got.some(p => p.name === 'player_info' && p.data['action'] === 'remove_player'));
    const removed = player.got.find(p => p.name === 'player_info' && p.data['action'] === 'remove_player')!;
    expect(removed.data['data']).toMatchObject([{ uuid }]);
  });
});

it('close() kicks the player and frees the port', async () => {
  await rig.start();
  const player = await rig.joinGame();
  const started = Date.now();
  await rig.proxy.close();
  expect(Date.now() - started).toBeLessThan(900);
  await until(() => player.kickedWith !== null);
  await new Promise<void>((resolve, reject) => {
    const probe = net.createServer().on('error', reject);
    probe.listen(rig.port, '127.0.0.1', () => probe.close(() => resolve()));
  });
});

it.each([['zero', 0], [42, 42]] as const)('shows onlineCount %s in the server list', async (setting, shown) => {
  rig.config.onlineCount = setting;
  await rig.start();
  await rig.joinGame();
  const response = await require('minecraft-protocol').ping({ host: '127.0.0.1', port: rig.port, version: '1.8.9' });
  expect(response.players.online).toBe(shown);
});

it('says in the server list where it leads, in two lines', async () => {
  await rig.start();
  const response = await require('minecraft-protocol').ping({ host: '127.0.0.1', port: rig.port, version: '1.8.9' });
  expect(response.description).toEqual({ text: '§f§lProxal\n§b→ §7a' });
});
