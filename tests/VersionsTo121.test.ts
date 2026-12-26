import { afterEach, beforeEach, expect, it } from 'vitest';
import { Packet, ProxyRig, loginOf, texts, until, wait } from './helpers/proxy';
import { playsOn, type } from './helpers/versions';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

// One for every change in a packet Proxal reads or sends itself.
playsOn(['1.20.2', '1.20.4', '1.20.6', '1.21.1', '1.21.3', '1.21.4'], () => rig);

const settings: Packet = {
  locale: 'de_de', viewDistance: 12, chatFlags: 0, chatColors: true, skinParts: 1, mainHand: 1, enableTextFiltering: false, enableServerListing: true, particleStatus: 'all',
};

it('passes the world of the server on, and tells every server what the client said about itself', async () => {
  rig.version = '1.21.4';
  const { a, b } = await rig.start();
  // Sent the way the game does it, right after the login.
  rig.settings = settings;
  const player = rig.join();
  await until(() => player.got.some(p => p.name === 'login'));
  const registries = player.got.filter(p => p.name === 'registry_data').map(p => p.data['id']);
  expect(registries).toContain('minecraft:dimension_type');
  expect(new Set(registries).size).toBe(registries.length);

  await rig.switcher.switchTo('b');
  for (const server of [a!, b!]) {
    // The player may repeat them on a switch, but nobody may make up others.
    const told = server.configured.filter(p => p.name === 'settings').map(p => `${p.data['locale']} ${p.data['viewDistance']}`);
    expect([...new Set(told)]).toEqual(['de_de 12']);
    expect(server.configured.filter(p => p.name === 'finish_configuration')).toHaveLength(1);
  }
  expect(rig.errors).toEqual([]);
});

it('goes along when a network moves the player on by itself', async () => {
  rig.version = '1.21.4';
  const { a } = await rig.start();
  const player = await rig.joinGame();
  const server = a!.latest as unknown as { state: string };
  a!.latest.write('start_configuration', {});
  await until(() => a!.received.some(p => p.name === 'configuration_acknowledged'));
  server.state = 'configuration';
  // Nothing of the game may reach a client in between.
  rig.proxy.sendToClient('chat', { message: '{"text":"too early"}', position: 0 });
  rig.proxy.sendToServer('chat', { message: '/tooearly' });
  await wait(30);
  a!.latest.write('finish_configuration', {});
  await until(() => a!.configured.filter(p => p.name === 'finish_configuration').length === 2);
  server.state = 'play';
  a!.latest.write('login', loginOf('1.21.4'));
  a!.say('welcome');
  await until(() => texts(player).includes('welcome'));
  type(rig, player, '/hello');
  await until(() => a!.chats().length > 0);
  expect(a!.chats()).toEqual(['/hello']);
  expect(texts(player)).toEqual(['welcome']);
  expect(player.got.filter(p => p.name === 'start_configuration')).toHaveLength(1);
  expect(rig.errors).toEqual([]);
});

it('keeps the player when the next server turns them away before the game', async () => {
  rig.version = '1.20.4';
  const { a, full } = await rig.start({ a: undefined, full: undefined });
  const player = await rig.joinGame();
  (full as unknown as { server: { options: { beforeLogin: unknown } } }).server.options.beforeLogin = (client: { once(name: string, f: () => void): void; write(name: string, data: object): void; removeAllListeners(name: string): void }) => {
    setImmediate(() => {
      client.removeAllListeners('login_acknowledged');
      client.once('login_acknowledged', () => {
        (client as unknown as { state: string }).state = 'configuration';
        client.write('disconnect', { reason: { type: 'string', value: 'full' } });
      });
    });
  };
  await expect(rig.switcher.switchTo('full')).rejects.toThrow('disconnected before login');
  await until(() => a!.clients.length === 2);
  a!.say('back again');
  await until(() => texts(player).includes('back again'));
  expect(player.ended).toBe(false);
});

it('tells a player who is not in the game yet why there is no server', async () => {
  rig.version = '1.21.1';
  await rig.start({ dead: null });
  const player = rig.join();
  const reason = await new Promise(resolve => player.once('disconnect', (d: Packet) => resolve(JSON.stringify(d['reason']))));
  expect(reason).toContain('Connection failed');
});
