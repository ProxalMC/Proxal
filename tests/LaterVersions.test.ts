import * as crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toJson, toNbt } from '../src/core/ChatNbt';
import { Dialect } from '../src/core/Dialect';
import { Exchange, deriveKeys } from '../src/core/KeyExchange';
import { Player, ProxyRig, components, until, wait } from './helpers/proxy';

const { createSerializer, createDeserializer } = require('minecraft-protocol');

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(async () => {
  vi.unstubAllGlobals();
  if (rig.port) await rig.stop();
});

const reads = (version: string, state: string, isServer: boolean, hex: string) => {
  const { data, metadata } = createDeserializer({ version, state, isServer }).parsePacketBuffer(Buffer.from(hex, 'hex'));
  expect(metadata.size).toBe(hex.length / 2);
  return data.params;
};
const idOf = (version: string, state: string, direction: string, name: string): string => {
  const { mappings } = require('minecraft-data')(version).protocol[state][direction].types.packet[1][0].type[1];
  return Object.keys(mappings).find(id => mappings[id] === name)!.slice(2);
};

// All bytes in here were written by the classes of the game itself.
describe('the key exchange of 26.4', () => {
  const pair = (byte: string): { privateKey: crypto.KeyObject; publicKey: Buffer } => {
    const privateKey = crypto.createPrivateKey({ key: Buffer.from(`302e020100300506032b656e04220420${byte.repeat(32)}`, 'hex'), type: 'pkcs8', format: 'der' });
    return { privateKey, publicKey: crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) };
  };
  const client = pair('01');
  const server = pair('02');
  const shared = { clientKey: client.publicKey, serverKey: server.publicKey, serverName: 'server', clientName: 'Tester', salt: -1234567890123456789n, protocol: 778 };

  it.each([
    [true, '0f216d79f1f9f8450b4c067e87a361a3fe747f8eb9dde3ce10feb4fc654c545c', '84500774e9a377be', 'b24b3f344ab398ed'],
    [false, '875a7f5043243562b94cc36f993b39a5add1f4f36eee7eea64f74ad745f6a3c0', 'e2c362799eca27e1', '53f9453a1632e4d3'],
  ])('comes to the same as the game (signed in: %s)', (authenticate, signature, toServer, toClient) => {
    const ends: Exchange[] = [{ ...shared, authenticate, side: 'client', privateKey: client.privateKey }, { ...shared, authenticate, side: 'server', privateKey: server.privateKey }];
    for (const [i, end] of ends.entries()) {
      const keys = deriveKeys(end);
      const [out, into] = i === 0 ? [toServer, toClient] : [toClient, toServer];
      expect(keys.signature.toString('hex')).toBe(signature);
      expect(keys.serverId).toBe('J1HS2KDKEF4GM37OO1RVDS8NEF5Q4U9538M94GLO');
      expect(keys.cipher.update('a packet').toString('hex')).toBe(out);
      expect(keys.decipher.update(Buffer.from(into, 'hex')).toString()).toBe('a packet');
    }
  });

  it('reads the packets of it', () => {
    const key = `2c${server.publicKey.toString('hex')}`;
    const asked = reads('26.4', 'login', false, `${idOf('26.4', 'login', 'toClient', 'encryption_begin')}eeddef0b82167eeb06736572766572${key}01`);
    expect(asked).toMatchObject({ serverId: 'server', publicKey: server.publicKey, shouldAuthenticate: true });
    expect(BigInt(asked.salt)).toBe(shared.salt);
    const answer = reads('26.4', 'login', true, `${idOf('26.4', 'login', 'toServer', 'encryption_begin')}2c${client.publicKey.toString('hex')}${'ab'.repeat(32)}`);
    expect(answer).toEqual({ publicKey: client.publicKey, signature: Buffer.alloc(32, 0xab) });
  });

  describe.each(['26.4', '26.4.1'])('through Proxal on %s', (version) => {
    const id = '11111111222233334444555555555555';
    let joined: string | null;
    let known: boolean;
    beforeEach(async () => {
      joined = null;
      known = true;
      vi.stubGlobal('fetch', async (url: string, init?: { body: string }) => {
        if (url.endsWith('/join')) {
          const { accessToken, selectedProfile, serverId } = JSON.parse(init!.body);
          expect([accessToken, selectedProfile]).toEqual(['of the player', id]);
          joined = serverId;
          return new Response(null, { status: 204 });
        }
        const query = new URL(url).searchParams;
        return known && query.get('serverId') === joined ? Response.json({ id, name: query.get('username') }) : new Response(null, { status: 204 });
      });
      rig.version = version;
      rig.account = { haveCredentials: true, accessToken: 'of the player' };
      rig.settings = { locale: 'de_de', particleStatus: 'all' };
    });
    const join = async (): Promise<Player> => {
      const servers = await rig.start();
      const { server } = rig.proxy as unknown as { server: { options: Record<string, unknown>; onlineModeExceptions: object } };
      server.options['online-mode'] = true;
      const player = rig.join();
      (player as unknown as { session: object }).session = { selectedProfile: { id } };
      Object.assign(player, { servers, exceptions: server.onlineModeExceptions });
      return player;
    };

    it('lets a player in who is who they say', async () => {
      const player = await join();
      // The game sends the confirmation and its first words after it in one go.
      player.prependOnceListener('success', () => { player.socket.cork(); process.nextTick(() => player.socket.uncork()); });
      await until(() => player.got.some(p => p.name === 'login'));
      const { a } = (player as unknown as { servers: { a: { configured: Array<{ name: string; data: Record<string, unknown> }> } } }).servers;
      expect(a.configured.filter(p => p.name === 'settings').map(p => p.data['locale'])).toEqual(['de_de']);
      expect(rig.proxy.getPlayerId()).toBe('11111111-2222-3333-4444-555555555555');
      expect((player as unknown as { cipher: object | null }).cipher).not.toBeNull();
      expect((player as unknown as { compressionThreshold: number }).compressionThreshold).toBe(256);
      // Nobody may get past the check by using the name afterwards.
      expect((player as unknown as { exceptions: object }).exceptions).toEqual({});
      expect(rig.errors).toEqual([]);
    });

    it.each(['Mojang does not know of', 'is signed with other keys'])('turns away a login that %s', async (kind) => {
      known = kind !== 'Mojang does not know of';
      const player = await join();
      if (known) {
        const { write } = player;
        player.write = (name, data) => write.call(player, name, name === 'encryption_begin' ? { ...data, signature: Buffer.alloc(32) } : data);
      }
      await until(() => player.ended);
      expect(player.got.some(p => p.name === 'success')).toBe(false);
      expect(rig.proxy.getUsername()).toBeNull();
    });
  });
});

it.each([
  ['26.3', '010001fffe012c', { onGround: true, steps: [{ ticks: 0, dX: 1, dY: -2, dZ: 300 }] }],
  ['26.3', '05020001fffe0003c80100040005fffa', { onGround: true, steps: [{ ticks: 2, dX: 1, dY: -2, dZ: 3 }, { ticks: 200, dX: 4, dY: 5, dZ: -6 }] }],
  ['26.4', '010001fffe012c', { onGround: true, steps: [{ ticks: 0, dX: 1, dY: -2, dZ: 300 }] }],
  ['26.4', '0501020001fffe0003c80100040005fffa', { onGround: true, startImmediately: true, steps: [{ ticks: 2, dX: 1, dY: -2, dZ: 3 }, { ticks: 200, dX: 4, dY: 5, dZ: -6 }] }],
])('reads and writes how an entity moves on %s (%s)', (version, move, expected) => {
  const hex = `${idOf(version, 'play', 'toClient', 'rel_entity_move')}ac02${move}`;
  const params = reads(version, 'play', false, hex);
  expect(params).toEqual({ entityId: 300, move: expected });
  expect(createSerializer({ version, state: 'play', isServer: true }).createPacketBuffer({ name: 'rel_entity_move', params }).toString('hex')).toBe(hex);
});

it.each([
  ['26.4', '166d696e6563726166743a616476616e63655f74696d650474727565216d696e6563726166743a77617465725f736f757263655f636f6e76657273696f6e023137',
    [{ name: 'minecraft:advance_time', value: 'true' }, { name: 'minecraft:water_source_conversion', value: '17' }]],
  ['26.4.1', '0004747275653a023137', [{ ruleId: 0, value: 'true' }, { ruleId: 58, value: '17' }]],
])('reads and writes game rules on %s', (version, rules, entries) => {
  const hex = `${idOf(version, 'play', 'toServer', 'set_game_rule')}02${rules}`;
  expect(reads(version, 'play', true, hex)).toEqual({ entries });
  expect(createSerializer({ version, state: 'play', isServer: false }).createPacketBuffer({ name: 'set_game_rule', params: { entries } }).toString('hex')).toBe(hex);
});

it.each(['1.20.4', '26.4'])('passes on all equipment of an entity on %s', (version) => {
  const item = version === '1.20.4' ? { present: false } : { itemCount: 0 };
  const bytes = createSerializer({ version, state: 'play', isServer: true }).createPacketBuffer({ name: 'entity_equipment', params: { entityId: 1, equipments: [{ slot: 0, item }, { slot: 1, item }] } }) as Buffer;
  const before = bytes.toString('hex');
  expect(reads(version, 'play', false, before).equipments).toHaveLength(2);
  createDeserializer({ version, state: 'play', isServer: false }).parsePacketBuffer(bytes);
  expect(bytes.toString('hex')).toBe(before);
});

it('names clicks and hovers the way 1.21.5 does', () => {
  const back = (value: unknown) => JSON.parse(toJson(toNbt(JSON.stringify(value), true)));
  const hoverEvent = { action: 'show_text', value: 'tip' };
  expect(back({ text: '', extra: [{ text: 'a', clickEvent: { action: 'run_command', value: '/x' }, hoverEvent }] }))
    .toEqual({ text: '', extra: [{ text: 'a', click_event: { action: 'run_command', command: '/x' }, hover_event: { action: 'show_text', value: 'tip' } }] });
  for (const [action, field] of [['suggest_command', 'command'], ['open_url', 'url'], ['copy_to_clipboard', 'value']]) {
    expect(back({ text: 'a', clickEvent: { action, value: 'v' } })).toEqual({ text: 'a', click_event: { action, [field!]: 'v' } });
  }
  expect(back({ text: 'a', clickEvent: { action: 'change_page', value: '2' } }).click_event).toEqual({ action: 'change_page', page: 2 });
});

it('keeps the menus clickable, and every line of other players, which the client counts', async () => {
  rig.version = '26.4';
  const { a } = await rig.start();
  const allowed: boolean[] = [];
  rig.bus.on('s2c', 'chat', (event) => { allowed.push(event.canModify); if (event.canModify) event.cancel(); });
  const player = await rig.joinGame();
  rig.proxy.sendToClient('chat', { message: '{"text":"menu","clickEvent":{"action":"run_command","value":"/proxal"}}', position: 0 });
  a!.latest.write('player_chat', {
    globalIndex: 0, senderUuid: '11111111-2222-3333-4444-555555555555', index: 0, plainMessage: 'hi', timestamp: 1n, salt: 1n, previousMessages: [],
    filterType: 0, type: { chatType: 0 }, networkName: { type: 'string', value: 'Steve' },
  });
  await until(() => allowed.length === 1 && player.got.some(p => p.name === 'player_chat'));
  await wait(20);
  expect(allowed).toEqual([false]);
  expect(JSON.parse(components(player)[0]!)).toEqual({ text: 'menu', click_event: { action: 'run_command', command: '/proxal' } });
  expect(rig.errors).toEqual([]);
});

it.each(['1.21.5', '26.2'])('reads the order of the tab list on %s', (version) => {
  // Every client is checked before its first packet of the game, and that puts it right.
  expect(Dialect.supports(require('minecraft-data')(version).version.version)).toBe(true);
  // 0x40 is the order and nothing else. 300 takes two bytes, where a hat would take one.
  const params = reads(version, 'play', false, `${idOf(version, 'play', 'toClient', 'player_info')}4001${'11'.repeat(16)}ac02`);
  expect(params.data[0]).toMatchObject({ listPriority: 300 });
});
