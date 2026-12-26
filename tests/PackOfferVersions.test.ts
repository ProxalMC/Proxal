import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PackOffer } from '../plugins/icons/PackOffer';
import { FakeServer, Packet, Player, ProxyRig, until, wait } from './helpers/proxy';

const HASH = '0123456789abcdef0123456789abcdef01234567';
const OURS = '01234567-89ab-cdef-0123-456789abcdef';
const THEIRS = '11111111-2222-3333-4444-555555555555';
const [LOADED, DECLINED, FAILED, ACCEPTED] = [0, 1, 2, 3];

let rig: ProxyRig;
let pack: PackOffer;
let a: FakeServer;
let b: FakeServer;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

async function start(version: string): Promise<Player> {
  rig.version = version;
  ({ a, b } = await rig.start() as { a: FakeServer; b: FakeServer });
  pack = new PackOffer({
    pack: { hash: HASH, path: `/${HASH}.zip`, serve() {} },
    installed: () => false,
    endpoint: () => 'proxal:25565',
    sendToClient: (name, data) => rig.proxy.sendToClient(name, data),
    sendChat() {}, onChange() {}, log: { info() {} },
  });
  pack.subscribe(rig.bus);
  return rig.joinGame();
}

/** The server says where the player stands, and the game confirms it. */
async function place(player: Player, server = a): Promise<void> {
  const before = player.got.filter(p => p.name === 'position').length;
  const at = { x: 0, y: 64, z: 0, yaw: 0, pitch: 0 };
  server.latest.write('position', { ...at, dx: 0, dy: 0, dz: 0, flags: rig.version === '26.4' ? {} : 0, teleportId: 1, dismountVehicle: false });
  await until(() => player.got.filter(p => p.name === 'position').length > before);
  player.write('position_look', { ...at, onGround: true, flags: { onGround: true, hasHorizontalCollision: false } });
}

const offers = (player: Player) => player.got.filter(p => (p.name === 'resource_pack_send' || p.name === 'add_resource_pack') && p.data['hash'] === HASH);
const answers = (server = a) => [...server.configured, ...server.received].filter(p => p.name === 'resource_pack_receive').map(p => p.data);
const answer = (player: Player, result: number, whose: Packet = { uuid: OURS, hash: HASH }) => player.write('resource_pack_receive', { ...whose, result });

// One for every change in the packets, from the first version that has it.
describe.each(['1.8.9', '1.10.2', '1.12.2', '1.17.1', '1.20.2', '1.20.4', '1.20.6', '1.21.11', '26.4'])('Minecraft %s', (version) => {
  it('is offered the pack, and keeps the answer from the server', async () => {
    const player = await start(version);
    await place(player);
    await until(() => offers(player).length === 1);
    expect(offers(player)[0]!.data['url']).toBe(`http://proxal:25565/${HASH}.zip`);
    if ('forced' in offers(player)[0]!.data) expect(offers(player)[0]!.data['forced']).toBe(false);

    answer(player, ACCEPTED);
    answer(player, LOADED);
    await until(() => pack.loaded);
    await wait(30);
    expect(answers()).toEqual([]);
    expect(rig.errors).toEqual([]);
  });
});

describe.each(['1.12.2', '1.20.2'])('where the answer names no pack: Minecraft %s', (version) => {
  const theirs = { url: 'http://x/y.zip', hash: 'theirs', forced: false };

  it("leaves a server's own pack alone, and the answer to it", async () => {
    const player = await start(version);
    a.latest.write('resource_pack_send', theirs);
    await until(() => player.got.some(p => p.name === 'resource_pack_send'));
    await place(player);
    answer(player, ACCEPTED);
    answer(player, LOADED);
    await until(() => answers().length === 2);
    expect(offers(player)).toHaveLength(0);
    expect(pack.loaded).toBe(false);
  });

  it('knows which one is meant when theirs comes while ours still loads', async () => {
    const player = await start(version);
    await place(player);
    await until(() => offers(player).length === 1);
    answer(player, ACCEPTED);
    await wait(30);
    a.latest.write('resource_pack_send', theirs);
    await until(() => player.got.some(p => p.data['hash'] === 'theirs'));
    answer(player, ACCEPTED);
    answer(player, FAILED);
    answer(player, LOADED);
    await until(() => answers().length === 2);
    expect(answers().map(({ result }) => result)).toEqual([ACCEPTED, LOADED]);
    expect(pack.loaded).toBe(false);
  });

  it('is asked for theirs when that replaced our question', async () => {
    const player = await start(version);
    await place(player);
    await until(() => offers(player).length === 1);
    a.latest.write('resource_pack_send', theirs);
    await until(() => player.got.some(p => p.data['hash'] === 'theirs'));
    answer(player, DECLINED);
    await until(() => answers().length === 1);
  });
});

describe.each(['1.20.4', '26.4'])('where packs stack: Minecraft %s', (version) => {
  async function loaded(): Promise<Player> {
    const player = await start(version);
    await place(player);
    await until(() => offers(player).length === 1);
    answer(player, LOADED);
    await until(() => pack.loaded);
    return player;
  }

  it("keeps the icons next to a server's own pack", async () => {
    const player = await loaded();
    answer(player, LOADED, { uuid: THEIRS });
    await until(() => answers().length === 1);
    expect(pack.loaded).toBe(true);
  });

  it('goes back to text when the game drops the pack later', async () => {
    const player = await loaded();
    answer(player, 7);
    await until(() => !pack.loaded);
    expect(answers()).toEqual([]);
  });

  it('offers it again in the next world after the server removed every pack', async () => {
    const player = await loaded();
    a.latest.write('remove_resource_pack', { uuid: THEIRS });
    await wait(30);
    expect(pack.loaded).toBe(true);

    a.latest.write('remove_resource_pack', {});
    await until(() => !pack.loaded);
    expect(offers(player)).toHaveLength(1);
    await rig.switcher.switchTo('b');
    await until(() => player.got.filter(p => p.name === 'login').length === 2);
    await place(player, b);
    await until(() => offers(player).length === 2);
  });
});

it('hears the answer that comes while the player is between two servers', async () => {
  const player = await start('1.21.11');
  await place(player);
  await until(() => offers(player).length === 1);
  // As soon as the client is told to leave the game phase, the reload is done.
  player.once('start_configuration', () => setImmediate(() => { answer(player, LOADED); answer(player, LOADED, { uuid: THEIRS }); }));
  await rig.switcher.switchTo('b');
  await until(() => pack.loaded);
  await wait(50);
  expect(answers().filter(({ uuid }) => uuid === OURS)).toEqual([]);
  expect(rig.errors).toEqual([]);
});
