import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toLegacyText } from '../src/core/ChatText';
import { FakeServer, LOGIN, Player, freePort, until, wait } from './helpers/proxy';

/**
 * Proxal as it is really started, with the config of somebody who has used it for
 * a while, between a server and a client. What it does here may not change with
 * how it is built inside.
 */
const mc = require('minecraft-protocol');
const REPO = path.join(__dirname, '..');

let dir: string;
let child: ChildProcess;
let output = '';
let hypixel: FakeServer;
let other: FakeServer;
let player: Player;

const LINE = '▬'.repeat(30);

const lines = (): string[] => player.got
  .filter(p => p.name === 'chat' && p.data['position'] !== 2)
  .map(p => toLegacyText(p.data['message'] as string));
const bars = (): string[] => player.got
  .filter(p => p.name === 'chat' && p.data['position'] === 2)
  .map(p => toLegacyText(p.data['message'] as string));
const plain = (): string => lines().join('\n').replace(/§./g, '');
const type = (message: string): void => player.write('chat', { message });
const requests = (): string => (fs.existsSync(path.join(dir, 'web.log')) ? fs.readFileSync(path.join(dir, 'web.log'), 'utf8') : '');

/** What reached `server` because of `act`, once `done` holds and nothing more follows. */
async function reaching(server: FakeServer, act: () => void, done: () => boolean = () => true): Promise<unknown[]> {
  const before = server.chats().length;
  act();
  await until(done, 4000).catch(() => { throw new Error(`${done} never held.\n${plain()}\n--- log\n${output}`); });
  await wait(250);
  return server.chats().slice(before);
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-behaviour-'));
  const place = (client: { write(name: string, data: Record<string, unknown>): void }): void => {
    client.write('login', LOGIN);
    client.write('position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0 });
  };
  hypixel = new FakeServer(await freePort(), place);
  other = new FakeServer(await freePort(), place);
  const port = await freePort();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    listenHost: '127.0.0.1',
    defaultServer: 'hyp',
    servers: [
      { name: 'hyp', host: 'mc.hypixel.net', port: hypixel.port },
      { name: 'other', host: 'localhost', port: other.port },
    ],
    auth: { username: 'Tester', offline: true },
    pluginDir: path.join(REPO, 'plugins'),
    logLevel: 'debug',
    chat: { filters: ['advert'] },
    outgoing: { minGapMs: 1, jitterMs: 0, burst: 50, dedupeWindowMs: 0 },
    aliases: [{ name: 'pc', command: '/chat p', withArgs: '/pc {args}' }, { name: 'fours', command: '/mine' }],
    bedwars: { hypixelApiKey: 'key', autoWhoDelayMs: 20 },
    blacklist: { urchinApiKey: 'key', alerts: { delayMs: 0 }, partyChat: { enabled: true, delayMs: 0 } },
    party: { counter: { delayMs: 20 } },
    spotify: { enabled: true, userId: '123456', partySong: true },
  }));
  child = spawn(process.execPath, [
    '--require', path.join(__dirname, 'fixtures', 'fake-web.cjs'), '--import', 'tsx', path.join(REPO, 'src', 'index.ts'), '--port', String(port),
  ], { cwd: REPO, env: { ...process.env, NODE_ENV: 'development', PROXAL_DATA_DIR: dir, PROXAL_IMAGE: '', FAKE_WEB_LOG: path.join(dir, 'web.log') } });
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (data) => { output += data; });
  await until(() => output.includes('Proxal Proxy v'), 20_000).catch(() => { throw new Error(output); });

  player = mc.createClient({ host: '127.0.0.1', port, version: '1.8.9', username: 'Tester', auth: 'offline', hideErrors: true });
  player.got = [];
  player.on('packet', (data: Record<string, unknown>, meta: { name: string }) => player.got.push({ name: meta.name, data }));
  player.on('error', () => {});
  await until(() => player.got.some(p => p.name === 'position'), 5000);
}, 30_000);

afterAll(async () => {
  player?.end('');
  child?.kill();
  await wait(50);
  hypixel?.close();
  other?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('on Hypixel, with the features of an existing install', () => {
  it('sends nothing of its own accord', () => {
    expect(hypixel.chats()).toEqual([]);
  });

  it('relays what the player types, and expands aliases and queue names', async () => {
    const got = await reaching(hypixel, () => ['hello', '/pc', '/pc hi there', '/solos', '/fours', '/lobby'].forEach(type));
    // The player's own /fours wins over the queue command of that name.
    expect(got).toEqual(['hello', '/chat p', '/pc hi there', '/play bedwars_eight_one', '/mine', '/lobby']);
  });

  it('looks a starting game up by itself, and hides the reply it asked for', async () => {
    const got = await reaching(hypixel, () => hypixel.say(`${LINE}\nBed Wars\n${LINE}`), () => hypixel.chats().includes('/who'));
    expect(got).toEqual(['/who']);
    const alerts = await reaching(hypixel, () => hypixel.say('ONLINE: Cheater, Tester'), () => plain().includes('Lobby (2)'));
    expect(plain()).not.toContain('ONLINE:');
    expect(lines().join('\n')).toMatch(/Cheater.*CCC/);
    // The blacklist never saw the hidden line: tags in the ranking, but no alert of its own.
    expect(alerts).toEqual([]);
    expect(plain()).not.toContain('BL Cheater');
  });

  it('answers a /who the player typed with an alert, also to the party', async () => {
    const got = await reaching(hypixel, () => hypixel.say('ONLINE: Cheater, Tester'), () => plain().includes('BL Cheater'));
    expect(plain()).toContain('ONLINE: Cheater, Tester');
    expect(got).toEqual([expect.stringMatching(/^\/pc .*Cheater/)]);
  });

  it('follows the party with the chat channel', async () => {
    expect(await reaching(hypixel, () => hypixel.say("You have joined Alice's party!"))).toEqual(['/chat p']);
    expect(await reaching(hypixel, () => hypixel.say('You left the party.'))).toEqual(['/chat a']);
  });

  it('counts a party that joins', async () => {
    await reaching(hypixel, () => [5, 6, 7].forEach(n => hypixel.say(`P${n} has joined (${n}/16)!`)), () => plain().includes('Party of 3 joined'));
  });

  it('shows who sends an invite, and takes it', async () => {
    expect(await reaching(hypixel, () => type('/accept'), () => plain().includes('No party invite to accept'))).toEqual([]);
    await reaching(hypixel, () => hypixel.say('[MVP+] Alice has invited you to join their party!'), () => /Alice[^]*FKDR/.test(plain()));
    expect(await reaching(hypixel, () => type('/accept'))).toEqual(['/party accept Alice']);
  });

  it('answers !song in the party, and puts the song behind the bar of the server', async () => {
    const got = await reaching(hypixel, () => hypixel.say('Party > [MVP+] Alice: !song'), () => hypixel.chats().some(c => String(c).includes('Song')));
    expect(got).toEqual([expect.stringMatching(/^\/pc .*Song.*Artist/)]);
    hypixel.latest.write('chat', { message: JSON.stringify({ text: 'Mana 100' }), position: 2 });
    await until(() => bars().some(bar => /Mana 100.*Song/.test(bar)));
  });

  it('drops a filtered line and nothing else', async () => {
    await reaching(hypixel, () => ['buy this advert now', 'not that'].forEach(t => hypixel.say(t)), () => plain().includes('not that'));
    expect(plain()).not.toContain('advert');
  });

  it('answers the commands of every feature', async () => {
    for (const [command, answer] of [
      ['/proxal nh Alice', 'Original Name'], ['/proxal bw stats Bob', 'Bob'], ['/proxal bl check Cheater', 'BL Cheater'],
      ['/proxal sp', 'Spotify'], ['/proxal ac list', 'ScaffoldA'], ['/proxal alias', 'Aliases (2)'], ['/proxal party', 'Party'],
      ['/proxal icons off', 'Icons OFF'], ['/proxal help', '/proxal nh <player>'], ['/proxal', 'Blacklist'],
    ] as const) {
      player.got.length = 0;
      expect(await reaching(hypixel, () => type(command), () => plain().includes(answer))).toEqual([]);
      if (command === '/proxal') type('/proxal menu close');
    }
  });
});

describe('on any other server', () => {
  it('sends nothing the player did not type, whatever the server writes', async () => {
    player.got.length = 0;
    type('/proxal menu close');
    type('/proxal server other');
    await until(() => other.clients.length === 1 && plain().includes('Switching to other'), 5000);
    const atHypixel = hypixel.chats().length;
    await wait(300);
    const got = await reaching(other, () => {
      for (const line of [
        `${LINE}\nBed Wars\n${LINE}`, 'ONLINE: Cheater, Tester', "You have joined Alice's party!", 'You left the party.',
        '[MVP+] Alice has invited you to join their party!', 'Party > Alice: !song',
      ]) other.say(line);
      ['/accept', '/proxal bw who', '/solos', 'hello'].forEach(type);
    }, () => plain().includes('ONLINE: Cheater') && other.chats().includes('hello'));
    await wait(500);
    expect(other.chats()).toEqual([...got]);
    // All of it was typed. This server may have an /accept of its own.
    expect(got).toEqual(['/accept', '/solos', 'hello']);
    expect(hypixel.chats()).toHaveLength(atHypixel);
    expect(plain()).toContain('BedWars is not active here');
    // What was made for Hypixel is off here, and what works anywhere stays on, like the song.
    expect(plain()).not.toContain('BL Cheater');
    expect(bars().at(-1)).toContain('Song');
  });

  it('asked the web only what the features needed', () => {
    const hosts = new Set(requests().trim().split('\n').map(url => new URL(url).host));
    expect([...hosts].sort()).toEqual(['api.hypixel.net', 'api.lanyard.rest', 'api.mojang.com', 'api.urchin.gg', 'uapis.cn']);
  });
});
