import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CoreRig, chatOf } from './helpers/core';
import { FakeServer, LOGIN, Player, freePort, until, wait } from './helpers/proxy';

/** In a process of its own, since what is thrown here would end the test runner as well. */
const mc = require('minecraft-protocol');
const REPO = path.join(__dirname, '..');
const files = new CoreRig();
let child: ChildProcess;
let server: FakeServer;
let player: Player;
let output = '';

const WAYS = {
  handler: `api.packets.on('s2c', 'chat', () => { throw new Error('crash handler'); });`,
  timer: `setTimeout(() => { throw new Error('crash timer'); }, 50);`,
  promise: `setTimeout(() => { Promise.reject(new Error('crash promise')); }, 50);`,
  socket: `require('net').connect(1, '127.0.0.1');`,
};

beforeAll(async () => {
  for (const [id, code] of Object.entries(WAYS)) files.plugin(id, { permissions: ['packets:read'] }, `onEnable(api) { ${code} }`);
  // Not once, but for as long as it is allowed to.
  files.plugin('stubborn', {}, `onEnable() { setInterval(() => { throw new Error('crash again'); }, 20); }`);
  server = new FakeServer(await freePort(), client => client.write('login', LOGIN));
  const port = await freePort();
  fs.writeFileSync(path.join(files.dir, 'config.json'), JSON.stringify({
    listenHost: '127.0.0.1', defaultServer: 'a', servers: [{ name: 'a', host: '127.0.0.1', port: server.port }], auth: { username: 'Tester', offline: true },
    plugins: Object.fromEntries([...Object.keys(WAYS), 'stubborn'].map(id => [id, { enabled: true }])),
  }));
  child = spawn(process.execPath, ['--import', 'tsx', path.join(REPO, 'src', 'index.ts'), '--port', String(port)], {
    cwd: REPO, env: { ...process.env, NODE_ENV: 'development', PROXAL_DATA_DIR: files.dir, PROXAL_IMAGE: '' },
  });
  for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (data) => { output += data; });
  await until(() => output.includes('Proxal Proxy v'), 20_000).catch(() => { throw new Error(output); });
  player = mc.createClient({ host: '127.0.0.1', port, version: '1.8.9', username: 'Tester', auth: 'offline', hideErrors: true });
  player.got = [];
  player.on('packet', (data: Record<string, unknown>, meta: { name: string }) => player.got.push({ name: meta.name, data }));
  player.on('error', () => {});
  await until(() => player.got.some(p => p.name === 'login'), 5000);
}, 30_000);

afterAll(async () => {
  player?.end('');
  child?.kill();
  await wait(50);
  server?.close();
  await files.stop();
});

it('outlives every way a plugin can crash, and switches off one that does not stop', async () => {
  for (let i = 0; i < 6; i++) server.say(`line ${i}`);
  await until(() => chatOf(player).includes('line 5'));
  await until(() => output.includes('Plugin stubborn was switched off'), 4000).catch(() => { throw new Error(output); });
  for (const [id, message] of Object.entries({ handler: 'crash handler', timer: 'crash timer', promise: 'crash promise', socket: 'ECONNREFUSED' })) {
    expect(output, id).toMatch(new RegExp(`\\[${id}\\][^\\n]*failed:[^\\n]*${message}`));
  }
  const { plugins } = JSON.parse(fs.readFileSync(path.join(files.dir, 'config.json'), 'utf8'));
  expect(plugins).toMatchObject({
    stubborn: { enabled: false, stoppedBecause: expect.stringContaining('crash again') },
    handler: { enabled: false }, timer: { enabled: true }, socket: { enabled: true },
  });
  // The proxy goes on, for this player and the next.
  expect(child.exitCode).toBeNull();
  server.say('still here');
  await until(() => chatOf(player).includes('still here'));
  expect(player.ended).toBe(false);
});
