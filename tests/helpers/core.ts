import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Core } from '../../src/core/Core';
import { toLegacyText } from '../../src/core/ChatText';
import { FakeServer, Player, freePort, components, loginOf, until, wait, createPlayer } from './proxy';

// Everything runs from one copy of the sources, the way plugins get to see it.
require('tsx/cjs');
const { createCore } = require('../../src/core/Core') as typeof import('../../src/core/Core');
const mc = require('minecraft-protocol');
const realCreateClient = mc.createClient;

type Files = Record<string, string | object>;
export const HOSTS = { hypixel: 'mc.hypixel.net', other: 'play.example.org' };

/** All of Proxal, with servers that go by real host names but are on this machine. */
export class CoreRig {
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-core-'));
  readonly bundled = path.join(this.dir, 'bundled');
  readonly own = path.join(this.dir, 'plugins');
  readonly logged: string[] = [];
  /** What the event stream got to hear. */
  readonly events: Array<Record<string, unknown>> = [];
  servers!: Record<keyof typeof HOSTS, FakeServer>;
  core!: Core;
  port = 0;
  /** Of the servers and the player. */
  version = '1.8.9';
  private players: Player[] = [];

  /** Writes a plugin. `code` is the body of its class. */
  plugin(id: string, manifest: object, code: string, files: Files = {}, folder = this.own): void {
    const dir = path.join(folder, id);
    fs.mkdirSync(dir, { recursive: true });
    const all: Files = {
      'manifest.json': {
        id, name: id, description: 'd', version: '1.0.0', author: 'a', apiVersion: 1, dependencies: [], minecraftVersions: ['*'], permissions: [], ...manifest,
      },
      'index.js': `module.exports.default = class { ${code} };`,
      ...files,
    };
    for (const [name, content] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
  }

  /** With null for the config it is as if Proxal was never started here. */
  async start(config: object | null = {}, bundledPlugins = this.bundled): Promise<Core> {
    const modern = require('minecraft-data')(this.version).supportFeature('hasConfigurationState') as boolean;
    const place = (client: { write(name: string, data: object): void }): void => {
      client.write('login', loginOf(this.version));
      client.write('position', { x: 0, y: 64, z: 0, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, flags: modern ? {} : 0, teleportId: 1 });
    };
    this.servers ??= { hypixel: new FakeServer(await freePort(), place, this.version), other: new FakeServer(await freePort(), place, this.version) };
    this.port = await freePort();
    const file = path.join(this.dir, 'config.json');
    if (config) fs.writeFileSync(file, JSON.stringify({
      ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}),
      listenHost: '127.0.0.1', listenPort: this.port, defaultServer: 'hypixel', auth: { username: 'Tester', offline: true }, logLevel: 'debug',
      servers: Object.entries(HOSTS).map(([name, host]) => ({ name, host, port: this.servers[name as keyof typeof HOSTS].port })),
      outgoing: { enabled: true, minGapMs: 1, jitterMs: 0, burst: 50, dedupeWindowMs: 0, maxQueue: 12 },
      ...config,
    }));
    mc.createClient = (options: object) => realCreateClient({ ...options, host: '127.0.0.1', hideErrors: true });
    const log = (level: string) => (message: string): void => { this.logged.push(`${level} ${message}`); };
    this.core = createCore({
      dashboardDir: path.join(__dirname, '..', '..', 'dashboard'), dataDir: this.dir, bundledPlugins, flags: { port: this.port, offline: true },
      log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), setLevel() {}, close() {} } as never,
    });
    this.core.proxy.on('proxyEvent', (event: Record<string, unknown>) => this.events.push(event));
    await this.core.start();
    return this.core;
  }

  /** Like closing Proxal and starting it again. */
  async restart(config: object = {}, bundledPlugins = this.bundled): Promise<Core> {
    await this.leave();
    await this.core.stop();
    return this.start(config, bundledPlugins);
  }

  async join(username = 'Tester'): Promise<Player> {
    const player = createPlayer({ host: '127.0.0.1', port: this.port, version: this.version, username, auth: 'offline', hideErrors: true });
    player.got = [];
    player.on('packet', (data: Record<string, unknown>, meta: { name: string }) => player.got.push({ name: meta.name, data }));
    player.on('error', () => {});
    this.players.push(player);
    await until(() => player.got.some(p => p.name === 'position'));
    return player;
  }

  async leave(): Promise<void> {
    for (const player of this.players.splice(0)) player.end('');
    await until(() => this.core.plugins.environment === null).catch(() => {});
    await wait(20);
  }

  async switchTo(server: keyof typeof HOSTS): Promise<void> {
    const { length } = this.servers[server].clients;
    await this.core.switcher.switchTo(server);
    await until(() => this.servers[server].clients.length > length);
    await wait(50);
  }

  plugins(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(this.core.plugins.list().map(plugin => [plugin['id'], plugin]));
  }

  async stop(): Promise<void> {
    if (this.core) {
      await this.leave();
      await this.core.stop();
    }
    mc.createClient = realCreateClient;
    for (const server of Object.values(this.servers ?? {})) server.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Everything the player got to read in chat, without colours. */
export function chatOf(player: Player): string {
  return components(player).map(toLegacyText).join('\n').replace(/§./g, '');
}
