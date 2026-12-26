import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'crypto';
import * as net from 'net';
import * as path from 'path';
import { PackOffer, readPack } from '../plugins/icons/PackOffer';
import { WebRoutes } from '../src/core/WebRoutes';
import { ProxyEvent } from '../src/types/events';
import { FakeServer, Player, ProxyRig, until, wait } from './helpers/proxy';

const ZIP = path.join(__dirname, '..', 'plugins', 'icons', 'proxal-icons.zip');
const SPAWNED = { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, onGround: true };

let rig: ProxyRig;
let pack: PackOffer;
let web: WebRoutes;
let installed: boolean;
let logged: string[];
let changes: boolean[];
let chat: string[];
let a: FakeServer;

beforeEach(async () => {
  rig = new ProxyRig();
  installed = false;
  logged = [];
  changes = [];
  chat = [];
  a = (await rig.start())['a']!;
  const zip = readPack(ZIP, { error: m => rig.errors.push(m) })!;
  web = new WebRoutes((_req, res) => { res.writeHead(404, { Connection: 'close' }).end(); });
  for (const address of ['/proxal-icons.zip', zip.path]) web.add('icons', address, zip.serve);
  const make = () => new PackOffer({
    pack: zip,
    installed: () => installed,
    endpoint: () => rig.proxy.getClientEndpoint(),
    sendToClient: (name, data) => rig.proxy.sendToClient(name, data),
    sendChat: lines => chat.push(...lines),
    onChange: () => changes.push(pack.loaded),
    log: { info: m => logged.push(m) },
  });
  pack = make();
  // A new one for each login, as the plugin does it.
  let stops: Array<() => void> = [];
  rig.proxy.on('proxyEvent', (e: ProxyEvent) => {
    if (e.type !== 'connect') return;
    stops.forEach(stop => stop());
    stops = [];
    pack = make();
    pack.subscribe({ on: (direction, name, handler) => {
      rig.bus.on(direction, name, handler);
      const stop = () => rig.bus.off(direction, name, handler);
      stops.push(stop);
      return stop;
    } });
  });
  rig.proxy.serveWeb(web.server);
});
afterEach(() => rig.stop());

const offers = (player: Player) => player.got.filter(p => p.name === 'resource_pack_send').map(p => p.data as { url: string; hash: string });
const answers = () => a.received.filter(p => p.name === 'resource_pack_receive').map(p => p.data['hash']);

/** The server says where the player stands, and the game confirms it. */
async function place(player: Player): Promise<void> {
  const before = player.got.filter(p => p.name === 'position').length;
  a.latest.write('position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0 });
  await until(() => player.got.filter(p => p.name === 'position').length > before);
  player.write('position_look', SPAWNED);
}

async function spawn(): Promise<Player> {
  const player = await rig.joinGame();
  await place(player);
  await until(() => a.received.some(p => p.name === 'position_look'));
  await wait(30);
  return player;
}

describe('offering the pack', () => {
  it('waits until the player is in the world, then asks once', async () => {
    const player = await rig.joinGame();
    await wait(30);
    expect(offers(player)).toHaveLength(0);

    await place(player);
    player.write('position_look', SPAWNED);
    await until(() => offers(player).length > 0);
    await wait(30);
    expect(offers(player)).toHaveLength(1);
  });

  it('serves the pack under the hash it announced, and nothing else', async () => {
    const [offer] = offers(await spawn());
    const res = await fetch(offer!.url);
    const body = Buffer.from(await res.arrayBuffer());
    expect(crypto.createHash('sha1').update(body).digest('hex')).toBe(offer!.hash);
    expect((await fetch(new URL('/config.json', offer!.url))).status).toBe(404);
  });

  it('asks at once when it is switched on in the middle of a game', async () => {
    installed = true;
    const player = await spawn();
    expect(offers(player)).toHaveLength(0);

    installed = false;
    pack.inWorld();
    await until(() => offers(player).length === 1);
  });

  const RESPAWN = { dimension: 1, difficulty: 1, gamemode: 0, levelType: 'default' };

  it('asks again in the next world when the loading screen closed the question', async () => {
    const player = await spawn();
    a.latest.write('respawn', RESPAWN);
    await until(() => player.got.some(p => p.name === 'respawn'));
    // Movement from before the change: the loading screen is still to come.
    player.write('position_look', SPAWNED);
    await wait(50);
    expect(offers(player)).toHaveLength(1);

    await place(player);
    await until(() => offers(player).length === 2);
  });

  it('does not ask again in the next world once it was answered', async () => {
    const player = await spawn();
    player.write('resource_pack_receive', { hash: offers(player)[0]!.hash, result: 1 });
    await until(() => chat.length > 0);
    a.latest.write('respawn', RESPAWN);
    await until(() => player.got.some(p => p.name === 'respawn'));
    await place(player);
    await wait(50);
    expect(offers(player)).toHaveLength(1);
  });

  it('draws the icons at once and asks nothing when the pack is installed by hand', async () => {
    installed = true;
    const player = await spawn();
    expect(pack.loaded).toBe(true);
    expect(offers(player)).toHaveLength(0);
    expect((await fetch(`http://${rig.proxy.getClientEndpoint()}/proxal-icons.zip`)).status).toBe(200);
  });

  it('writes the offer and the answer to the log', async () => {
    const player = await spawn();
    const { url, hash } = offers(player)[0]!;
    player.write('resource_pack_receive', { hash, result: 2 });
    await until(() => logged.length === 2);
    expect(logged).toEqual([`Icon pack offered: ${url}`, 'Icon pack failed to load']);
  });

  // Proxal may run on another computer than the game, behind a firewall that lets
  // nothing but Minecraft through.
  it('is fetched from the address and port the game is connected to', async () => {
    const [offer] = offers(await spawn());
    expect(new URL(offer!.url).host).toBe(`127.0.0.1:${rig.port}`);
  });

  it('is fetched the way the player came, through a container or a port forward', async () => {
    const forward = net.createServer((from) => {
      const to = net.connect(rig.port, '127.0.0.1');
      for (const s of [from, to]) s.on('error', () => {});
      from.pipe(to).pipe(from);
    });
    await new Promise<void>(resolve => forward.listen(0, '127.0.0.1', resolve));
    const outside = (forward.address() as net.AddressInfo).port;
    const player = rig.join('Tester', outside);
    await until(() => player.got.some(p => p.name === 'login'));
    await place(player);
    await until(() => offers(player).length > 0);

    const { url } = offers(player)[0]!;
    expect(new URL(url).port).toBe(String(outside));
    expect((await fetch(url)).status).toBe(200);
    forward.close();
  });

  it('strips what Forge and DNS add to the address, and brackets IPv6', async () => {
    await rig.joinGame();
    const client = (rig.proxy as unknown as { downstream: { serverHost: string; serverPort: number } }).downstream;
    client.serverPort = 25565;
    const endpointFor = (host: string) => { client.serverHost = host; return rig.proxy.getClientEndpoint(); };
    expect(endpointFor('host.local\0FML\0')).toBe('host.local:25565');
    expect(endpointFor('mc.example.com.')).toBe('mc.example.com:25565');
    expect(endpointFor('fe80::1')).toBe('[fe80::1]:25565');
  });

  it('survives connections that send nothing, garbage or half a request', async () => {
    for (const bytes of ['', 'x', 'GE', 'GET / HTTP/1.1\r\n']) {
      const socket = net.connect(rig.port, '127.0.0.1');
      socket.on('error', () => {});
      await new Promise(resolve => socket.once('connect', resolve));
      if (bytes) socket.write(bytes);
      await wait(20);
      socket.resetAndDestroy();
    }
    expect(offers(await spawn())).toHaveLength(1);
  });

  it('hangs up on a connection that stays silent or never finishes its request', async () => {
    rig.proxy.serveWeb(web.server, 150);
    const player = await rig.joinGame();
    const closed = ['', 'GET / HTTP/1.1\r\nX: '].map(async (bytes) => {
      const socket = net.connect(rig.port, '127.0.0.1');
      socket.on('error', () => {});
      if (bytes) socket.write(bytes);
      // Trickling bytes must not extend it.
      const trickle = bytes ? setInterval(() => socket.write('x'), 30) : undefined;
      socket.resume();
      await new Promise(resolve => socket.once('close', resolve));
      clearInterval(trickle);
    });
    await Promise.race([Promise.all(closed), wait(1500).then(() => { throw new Error('still open'); })]);
    expect(player.ended).toBe(false);
  });

  it('runs on without the zip', () => {
    const errors: string[] = [];
    const missing = new PackOffer({
      pack: readPack('/nonexistent.zip', { error: m => errors.push(m) }),
      installed: () => false, endpoint: () => 'x:1', sendToClient() {}, sendChat() {}, onChange() {}, log: { info() {} },
    });
    expect(errors).toHaveLength(1);
    missing.inWorld();
    expect(missing.loaded).toBe(false);
  });
});

describe('the answer', () => {
  it('turns icons on only once the pack is loaded, and never reaches the server', async () => {
    const player = await spawn();
    const { hash } = offers(player)[0]!;
    player.write('resource_pack_receive', { hash, result: 3 });
    await wait(50);
    expect(pack.loaded).toBe(false);

    player.write('resource_pack_receive', { hash, result: 0 });
    await until(() => pack.loaded);
    expect(changes).toEqual([true]);
    expect(answers()).toEqual([]);
  });

  it('keeps text after a refusal, and says how to change that', async () => {
    const player = await spawn();
    player.write('resource_pack_receive', { hash: offers(player)[0]!.hash, result: 1 });
    await until(() => chat.length > 0);
    expect(chat.join()).toContain('/proxal icons off');
    expect(pack.loaded).toBe(false);
    expect(answers()).toEqual([]);
  });

  it("passes the answer to a server's own pack on, which replaces ours", async () => {
    const player = await spawn();
    player.write('resource_pack_receive', { hash: offers(player)[0]!.hash, result: 0 });
    await until(() => pack.loaded);

    player.write('resource_pack_receive', { hash: 'theirs', result: 0 });
    await until(() => answers().length === 1);
    expect(answers()).toEqual(['theirs']);
    expect(changes).toEqual([true, false]);
  });

  it('keeps the icons across a server switch, but not into the next login', async () => {
    const player = await spawn();
    player.write('resource_pack_receive', { hash: offers(player)[0]!.hash, result: 0 });
    await until(() => pack.loaded);
    await rig.switcher.switchTo('b');
    expect(pack.loaded).toBe(true);

    await rig.joinGame();
    expect(pack.loaded).toBe(false);
  });
});
