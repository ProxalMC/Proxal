import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigManager } from '../src/config/ConfigManager';
import { MojangError } from '../src/core/Mojang';
import { Whitelist } from '../src/core/Whitelist';
import { CoreRig, chatOf } from './helpers/core';
import { ProxyRig, until, wait } from './helpers/proxy';

const OWNER = '069a79f4-44e9-4726-a5be-fca90e38aaf5';
const OTHER = '853c80ef-3c37-49fd-aa49-938b674adae6';
const bare = (uuid: string) => uuid.replace(/-/g, '');

describe('Whitelist', () => {
  let dir: string;
  let file: string;
  let auth: { offline: boolean };
  let uuid: Mock<(name: string) => Promise<string | null>>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-whitelist-'));
    file = path.join(dir, 'whitelist.json');
    auth = { offline: false };
    uuid = vi.fn<(name: string) => Promise<string | null>>(async () => bare(OTHER));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const open = () => new Whitelist({ auth } as never, new ConfigManager(dir), { uuid }, { info() {}, error() {} });
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;

  it('takes the first player in, and nobody after that, also after a restart', () => {
    const list = open();
    expect(list.admit('Owner', OWNER)).toBe(true);
    expect(list.admit('Stranger', OTHER)).toBe(false);
    expect(saved()).toEqual([{ name: 'Owner', uuid: bare(OWNER) }]);
    expect(open().admit('Stranger', OTHER)).toBe(false);
    expect(open().admit('Owner', OWNER)).toBe(true);
  });

  it('knows the account, not the name', () => {
    open().admit('Owner', OWNER);
    expect(open().admit('Owner', OTHER)).toBe(false);
    expect(open().admit('Renamed', OWNER)).toBe(true);
    expect(saved()).toEqual([{ name: 'Renamed', uuid: bare(OWNER) }]);
  });

  it('takes a uuid written by hand, with dashes', () => {
    fs.writeFileSync(file, JSON.stringify([{ name: 'Owner', uuid: OWNER.toUpperCase() }]));
    expect(open().admit('Owner', OTHER)).toBe(false);
    expect(open().admit('Owner', OWNER)).toBe(true);
  });

  it('goes by the name in offline mode, and by the account from the first online login on', () => {
    auth.offline = true;
    expect(open().admit('Owner', 'made-up')).toBe(true);
    expect(saved()).toEqual([{ name: 'Owner' }]);
    expect(open().admit('oWNER', 'made-up')).toBe(true);
    expect(open().admit('Stranger', 'made-up')).toBe(false);

    auth.offline = false;
    expect(open().admit('Owner', OWNER)).toBe(true);
    expect(open().admit('Owner', OTHER)).toBe(false);
  });

  it('adds and removes others, but never the one who is playing', async () => {
    const list = open();
    list.admit('Owner', OWNER);
    await list.add('Friend');
    expect(list.names()).toEqual(['Owner', 'Friend']);
    expect(list.admit('Friend', OTHER)).toBe(true);
    await expect(list.add('friend')).rejects.toThrow('already');
    expect(() => list.remove('owner', 'Owner')).toThrow('yourself');
    expect(() => list.remove('Nobody', 'Owner')).toThrow('not on the whitelist');
    list.remove('FRIEND', 'Owner');
    expect(list.admit('Friend', OTHER)).toBe(false);
  });

  it('adds nobody it cannot tell apart', async () => {
    const list = open();
    list.admit('Owner', OWNER);
    await expect(list.add('../x')).rejects.toThrow('not a Minecraft name');
    uuid.mockResolvedValueOnce(null);
    await expect(list.add('NoSuchOne')).rejects.toThrow('No account');
    uuid.mockRejectedValueOnce(new MojangError('network', 'ENOTFOUND'));
    await expect(list.add('Friend')).rejects.toThrow('ENOTFOUND');
    expect(saved()).toHaveLength(1);
  });

  it('does not ask Mojang in offline mode', async () => {
    auth.offline = true;
    const list = open();
    list.admit('Owner', 'x');
    await list.add('Friend');
    expect(uuid).not.toHaveBeenCalled();
    expect(list.admit('Friend', 'x')).toBe(true);
  });

  it.each(['[{"name":"Owner"}', '{}', '["Owner"]', 'null'])('does not open up over a file it cannot read: %s', (content) => {
    fs.writeFileSync(file, content);
    expect(open).toThrow('whitelist.json');
    expect(fs.readFileSync(file, 'utf8')).toBe(content);
  });

  it('keeps the player in when the file cannot be written', () => {
    const list = open();
    fs.mkdirSync(file); // stands where the file would go
    expect(list.admit('Owner', OWNER)).toBe(true);
    expect(list.admit('Stranger', OTHER)).toBe(false);
  });
});

describe('joining', () => {
  let rig: ProxyRig;
  beforeEach(() => { rig = new ProxyRig(); });
  afterEach(() => rig.stop());

  // From 1.20.2 on a player is turned away in a phase of its own.
  it.each(['1.8.9', '1.20.4', '1.21.4', '26.4'])('turns a stranger away on %s before anything happens, and leaves the player alone', async (version) => {
    rig.version = version;
    const { a } = await rig.start();
    const player = await rig.joinGame();
    rig.events.length = 0;

    const stranger = rig.join('Stranger');
    let gone = false;
    stranger.on('end', () => { gone = true; });
    let reason = '';
    stranger.on('packet', (data: object, meta: { name: string }) => { if (/disconnect/.test(meta.name)) reason = JSON.stringify(data); });
    await until(() => gone);
    await wait(50);
    expect(reason).toContain('not on the whitelist');
    expect(rig.eventTypes()).toEqual([]);
    expect(a!.clients).toHaveLength(1);
    expect(player.ended).toBeFalsy();
  });

  it('turns a stranger away while nobody is playing', async () => {
    const { a } = await rig.start();
    const player = await rig.joinGame();
    player.end('');
    await until(() => rig.eventTypes().includes('disconnect'));
    const stranger = rig.join('Stranger');
    await until(() => stranger.kickedWith !== null);
    expect(stranger.kickedWith).toContain('not on the whitelist');
    expect(a!.clients).toHaveLength(1);
  });
});

describe('in the game', () => {
  let rig: CoreRig;
  beforeEach(() => { rig = new CoreRig(); });
  afterEach(() => rig.stop());

  it('tells the first player once, and lets them manage the list', async () => {
    await rig.start();
    let player = await rig.join();
    await until(() => chatOf(player).includes('You are the first to join'));
    player.write('chat', { message: '/proxal whitelist add Friend' });
    await until(() => chatOf(player).includes('Friend is on the whitelist now'));
    player.write('chat', { message: '/proxal whitelist' });
    await until(() => chatOf(player).includes('Tester, Friend'));
    player.write('chat', { message: '/proxal whitelist remove Tester' });
    await until(() => chatOf(player).includes('cannot remove yourself'));
    player.write('chat', { message: '/proxal whitelist remove Friend' });
    await until(() => chatOf(player).includes('Friend is no longer on the whitelist'));

    await rig.restart();
    player = await rig.join();
    await wait(50);
    expect(chatOf(player)).not.toContain('You are the first to join');
  });
});
