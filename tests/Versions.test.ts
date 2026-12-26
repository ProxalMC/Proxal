import { constants, publicEncrypt } from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toJson, toNbt } from '../src/core/ChatNbt';
import { toLegacyText } from '../src/core/ChatText';
import { Dialect } from '../src/core/Dialect';
import { Player, ProxyRig, until, wait } from './helpers/proxy';
import { type } from './helpers/versions';

const minecraftData = require('minecraft-data');
const mc = require('minecraft-protocol');

it('knows every release from 1.8 to 1.21.4 by its number, and nothing else', () => {
  const releases = (minecraftData.versions.pc as Array<{ releaseType: string; version: number; minecraftVersion: string }>)
    .filter(({ releaseType, version }) => releaseType === 'release' && version > 0);
  for (const { version, minecraftVersion } of releases) {
    expect(Dialect.supports(version), minecraftVersion).toBe(version >= 47 && version <= 769);
    // This is what the connection to the server is opened with.
    if (Dialect.supports(version)) expect(minecraftData(new Dialect(version).version).version.version, minecraftVersion).toBe(version);
  }
  for (const snapshot of [48, 76, 106, 0, -1, 0x40000001]) expect(Dialect.supports(snapshot)).toBe(false);
});

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.port ? rig.stop() : undefined);

describe('signed chat', () => {
  it('of another player cannot be held back, and does no harm', async () => {
    rig.version = '1.20.1';
    const { a } = await rig.start();
    const seen: unknown[] = [];
    rig.bus.on('s2c', 'chat', (event) => { seen.push(event.data['message'], event.canModify); if (event.canModify) event.cancel(); });
    const player = await rig.joinGame();
    const uuid = '11111111-2222-3333-4444-555555555555';
    const publicKey = require('crypto').generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' });
    a!.latest.write('player_info', {
      action: { add_player: true, initialize_chat: true },
      data: [{ uuid, player: { name: 'Steve', properties: [] }, chatSession: { uuid, publicKey: { expireTime: 0n, keyBytes: publicKey, keySignature: Buffer.alloc(8) } } }],
    });
    const message = { senderUuid: uuid, index: 0, plainMessage: 'hi "all"', timestamp: BigInt(Date.now()), salt: 1n, filterType: 0, type: 0, networkName: '{"text":"Steve"}' };
    // The second one refers to the first, which is where minecraft-protocol fails to check it.
    a!.latest.write('player_chat', { ...message, signature: Buffer.alloc(256, 1), previousMessages: [] });
    a!.latest.write('player_chat', { ...message, index: 1, signature: Buffer.alloc(256, 2), previousMessages: [{ id: 0, signature: Buffer.alloc(256, 1) }] });
    a!.latest.write('player_chat', { ...message, index: 2, previousMessages: [] });
    await until(() => seen.length === 6);
    await wait(20);
    const line = '{"text":"","extra":["<",{"text":"Steve"},"> ","hi \\"all\\""]}';
    expect(seen).toEqual([line, false, line, false, line, true]);
    expect(player.got.filter(p => p.name === 'player_chat')).toHaveLength(2);

    // Proxal confirms them to the server itself, and the client's own word on it stays here.
    player.write('message_acknowledgement', { count: 2 });
    type(rig, player, 'hello');
    await until(() => a!.chats().length === 1);
    expect(a!.received.filter(p => p.name === 'message_acknowledgement')).toHaveLength(0);
    expect(a!.received.find(p => p.name === 'chat_message')!.data).toMatchObject({ offset: 2 });
    expect(rig.errors).toEqual([]);
  });
});

describe('a version Proxal does not know', () => {
  it.each(['1.7.10', '1.21.5', '1.21.8'])('%s is told so in the server list and on joining', async (version) => {
    await rig.start();
    const { version: shown } = await mc.ping({ host: '127.0.0.1', port: rig.port, version });
    expect(shown).toEqual({ name: 'Proxal 1.8 - 1.21.4', protocol: -1 });

    const player = mc.createClient({ host: '127.0.0.1', port: rig.port, version, username: 'Tester', auth: 'offline', hideErrors: true });
    const reason = await new Promise<string>((resolve) => { player.on('disconnect', (d: { reason: string }) => resolve(d.reason)); player.on('error', () => {}); });
    expect(JSON.parse(reason).text).toContain('Proxal works with Minecraft 1.8 - 1.21.4');
    expect(rig.proxy.getUsername()).toBeNull();
  });
});

it('sends a player of a later version to the sign-in page, and takes them back afterwards', async () => {
  rig.version = '1.12.2';
  await rig.start();
  const player = await rig.joinGame();
  (rig.proxy as unknown as { spawnAuthWorld(data: object): void }).spawnAuthWorld({ verification_uri: 'https://example.com/link', user_code: 'ABCD' });
  await until(() => player.kickedWith !== null);
  expect(player.kickedWith).toContain('https://example.com/link and enter the code ABCD');
  await rig.joinGame();
});


/** Joins an online server, up to the point where the client has to answer the encryption request. */
async function askedToEncrypt(version: string): Promise<{ player: Player; request: Record<string, unknown> }> {
  rig.version = version;
  await rig.start();
  (rig.proxy as unknown as { server: { options: Record<string, unknown> } }).server.options['online-mode'] = true;
  const player = rig.join();
  player.removeAllListeners('encryption_begin');
  const request = await new Promise<Record<string, unknown>>(resolve => player.once('encryption_begin', resolve));
  return { player, request };
}

describe.each(['1.8.9', '1.19.2', '1.21.4'])('a broken answer to the encryption request on %s', (version) => {
  it.each(['a signature without a key', 'a secret of the wrong length', 'nonsense'])('%s ends that login and nothing else', async (kind) => {
    const { player, request } = await askedToEncrypt(version);
    const key = `-----BEGIN PUBLIC KEY-----\n${(request['publicKey'] as Buffer).toString('base64')}\n-----END PUBLIC KEY-----`;
    const encrypt = (data: Buffer) => publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, data);
    const token = kind === 'nonsense' ? Buffer.alloc(3) : encrypt(request['verifyToken'] as Buffer);
    const signed = kind === 'a signature without a key';
    const unheard: unknown[] = [];
    const hear = (err: unknown): void => { unheard.push(err); };
    process.on('uncaughtException', hear);
    try {
      const ended = new Promise(resolve => player.once('end', resolve));
      player.write('encryption_begin', {
        sharedSecret: encrypt(Buffer.alloc(5)), verifyToken: token,
        hasVerifyToken: !signed, crypto: signed ? { salt: 1n, messageSignature: Buffer.alloc(8) } : { verifyToken: token },
      });
      await ended;
      await wait(20);
      expect(unheard).toEqual([]);
      expect(rig.proxy.getUsername()).toBeNull();
    } finally {
      process.off('uncaughtException', hear);
    }
  });
});

it('has a client from 1.20.5 on prove who it is', async () => {
  const { player, request } = await askedToEncrypt('1.21.4');
  expect(request['shouldAuthenticate']).toBe(true);
  player.end('');
});

it('turns components into NBT and back', () => {
  const back = (value: unknown) => JSON.parse(toJson(toNbt(JSON.stringify(value))));
  expect(back('plain')).toEqual({ text: 'plain' });
  expect(back({ text: 'a', bold: true, extra: ['b', { text: 'c', extra: [] }] })).toEqual({ text: 'a', bold: 1, extra: [{ text: 'b' }, { text: 'c' }] });
  expect(back([{ text: 'a', color: 'red' }, 'b'])).toEqual({ text: 'a', color: 'red', extra: [{ text: 'b' }] });
  expect(back({ text: 'x', hoverEvent: { action: 'show_text', value: 'tip' } })).toEqual({ text: 'x', hoverEvent: { action: 'show_text', contents: 'tip' } });
  expect(toLegacyText(toJson(toNbt('{"text":"a","bold":true}')))).toBe('§la');
  // What a server sends for a text next to a component.
  expect(toJson({ type: 'compound', value: { extra: { type: 'list', value: { type: 'compound', value: [{ '': { type: 'string', value: 'b' } }] } } } })).toBe('{"extra":["b"]}');
  expect(toJson({ type: 'string', value: 'only text' })).toBe('"only text"');
});
