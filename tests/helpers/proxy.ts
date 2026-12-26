import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { AuthManager } from '../../src/auth/AuthManager';
import { toJson } from '../../src/core/ChatNbt';
import { GameStateTracker } from '../../src/core/GameStateTracker';
import { COMPRESSION, KEY_EXCHANGE_SINCE, acceptWithKeys, logInWithKeys } from '../../src/core/KeyExchange';
import { PacketBus } from '../../src/core/PacketBus';
import { ProxyCore } from '../../src/core/ProxyCore';
import { Whitelist, WhitelistEntry } from '../../src/core/Whitelist';
import { ServerSwitcher } from '../../src/core/ServerSwitcher';
import { DEFAULT_CONFIG, ProxalConfig } from '../../src/types/config';
import { ProxyEvent } from '../../src/types/events';

const mc = require('minecraft-protocol');
const realCreateClient = mc.createClient;

export type Packet = Record<string, unknown>;
export type Peer = EventEmitter & {
  write(name: string, data: Packet): void;
  end(reason?: string): void;
  ended: boolean;
  username: string;
  socket: net.Socket;
};
export type Player = Peer & { got: Array<{ name: string; data: Packet }>; kickedWith: string | null };

export const LOGIN = {
  entityId: 77, gameMode: 0, dimension: 0, difficulty: 1, maxPlayers: 20, levelType: 'default', reducedDebugInfo: false,
};

/** What a server of that version says to a player it lets in. */
export function loginOf(version: string): Packet {
  const { loginPacket } = require('minecraft-data')(version) as { loginPacket?: Packet };
  return { ...LOGIN, hashedSeed: [0, 0], viewDistance: 8, enableRespawnScreen: true, onlineMode: false, ...loginPacket, entityId: 77 };
}

export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Below the ports the system gives to outgoing connections, or a test running next to this one could be handed it first. */
export async function freePort(): Promise<number> {
  const port = 10_000 + Math.floor(Math.random() * 20_000);
  const s = net.createServer();
  const free = await new Promise<boolean>(resolve => s.on('error', () => resolve(false)).listen(port, '127.0.0.1', () => resolve(true)));
  await new Promise(resolve => s.close(resolve));
  return free ? port : freePort();
}

/** A client of minecraft-protocol, with what it lacks for the latest versions. */
export function createPlayer(options: { version: string } & Packet, account = {}): Player {
  const player = realCreateClient(options) as Player;
  if (require('minecraft-data')(options.version).version.version >= KEY_EXCHANGE_SINCE) logInWithKeys(player as never, account);
  return player;
}

/** A Minecraft server on loopback that remembers what it was sent. */
export class FakeServer {
  clients: Peer[] = [];
  received: Array<{ name: string; data: Packet }> = [];
  /** From the phase before the game. */
  configured: Array<{ name: string; data: Packet }> = [];
  private server: EventEmitter & { close(): void };

  constructor(readonly port: number, onLogin?: (client: Peer) => void, readonly version = '1.8.9') {
    this.server = mc.createServer({
      'online-mode': false, version, host: '127.0.0.1', port, keepAlive: false, hideErrors: true, errorHandler() {},
    });
    const data = require('minecraft-data')(version);
    const configures = data.supportFeature('hasConfigurationState') as boolean;
    // What minecraft-protocol lacks for the latest versions, see ProxyCore.
    this.server.on('connection', (client: Peer) => {
      const { write } = client;
      client.write = (name, fields) => write.call(client, name, name === 'success' ? { ...fields, sessionId: randomUUID(), options: COMPRESSION } : fields);
      if (data.version.version >= KEY_EXCHANGE_SINCE) acceptWithKeys(client as never, this.server as never, () => false, (err) => { throw err; });
    });
    this.server.on('login', (client: Peer) => {
      client.on('error', () => {});
      if (configures) client.on('packet', (data: Packet, meta: { name: string; state: string }) => { if (meta.state === 'configuration') this.configured.push({ name: meta.name, data }); });
    });
    // Behind the configuration phase, where there is one.
    this.server.on('playerJoin', (client: Peer) => {
      this.clients.push(client);
      client.on('packet', (data: Packet, meta: { name: string }) => this.received.push({ name: meta.name, data }));
      if (onLogin) onLogin(client);
      else client.write('login', loginOf(version));
    });
  }

  get latest(): Peer { return this.clients[this.clients.length - 1]!; }
  chats(): unknown[] {
    return this.received.flatMap(({ name, data }) => (name.startsWith('chat_command') ? [`/${String(data['command'])}`] : name.startsWith('chat') && 'message' in data ? [data['message']] : []));
  }
  say(text: string, to: Peer = this.latest): void {
    const content = JSON.stringify({ text });
    if (require('minecraft-data')(this.version).supportFeature('chatPacketsUseNbtComponents')) {
      to.write('system_chat', { content: { type: 'compound', value: { text: { type: 'string', value: text } } }, isActionBar: false });
    } else if (require('minecraft-data')(this.version).isNewerOrEqualTo('1.19')) to.write('system_chat', { content, type: 1, isActionBar: false });
    else to.write('chat', { message: content, position: 0, sender: '00000000-0000-0000-0000-000000000000' });
  }
  close(): void { this.server.close(); }
}

/**
 * The real ProxyCore between real minecraft-protocol peers. Upstream logins skip
 * Microsoft, but otherwise go down the same path as an online player's.
 */
export class ProxyRig {
  readonly proxalDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-rig-')), 'proxal');
  readonly bus = new PacketBus(false, m => this.errors.push(m));
  readonly tracker = new GameStateTracker();
  readonly errors: string[] = [];
  readonly events: ProxyEvent[] = [];
  /** Options of every upstream client the proxy asked for. */
  readonly upstreamOptions: Array<Record<string, unknown>> = [];
  /** Who may join. As long as it is empty, the first player is put on it. */
  whitelist: WhitelistEntry[] = [];
  config: ProxalConfig = structuredClone(DEFAULT_CONFIG);
  proxy!: ProxyCore;
  switcher!: ServerSwitcher;
  port = 0;
  /** Of the servers and the players. */
  version = '1.8.9';
  /** What the players say about themselves, where there is a configuration phase. */
  settings: Packet = {};
  /** How the players are signed in, from 26.4 on. */
  account: { haveCredentials?: boolean; accessToken?: string } = {};
  private servers: FakeServer[] = [];
  private players: Player[] = [];

  /** `servers` maps a name to its login behaviour, or to null for one that refuses connections. */
  async start(
    servers: Record<string, ((client: Peer) => void) | undefined | null> = { a: undefined, b: undefined },
    { offline = false, connect }: { offline?: boolean; connect?: (options: Record<string, unknown>) => Record<string, unknown> } = {},
  ): Promise<Record<string, FakeServer>> {
    fs.mkdirSync(this.proxalDir);
    const out: Record<string, FakeServer> = {};
    this.config.servers = [];
    for (const [name, onLogin] of Object.entries(servers)) {
      const port = await freePort();
      this.config.servers.push({ name, host: '127.0.0.1', port });
      if (onLogin === null) continue;
      out[name] = new FakeServer(port, onLogin, this.version);
      this.servers.push(out[name]!);
    }
    this.port = await freePort();
    Object.assign(this.config, { listenPort: this.port, listenHost: '127.0.0.1', defaultServer: this.config.servers[0]!.name });
    this.config.auth = { username: 'Tester', offline: true };
    this.config.reconnect = { enabled: true, maxAttempts: 2, initialDelayMs: 100 };
    this.tracker.subscribe(this.bus);

    mc.createClient = (options: Record<string, unknown>) => {
      this.upstreamOptions.push(options);
      return realCreateClient({ ...options, auth: 'offline', hideErrors: true, ...connect?.(options) });
    };

    const log = { info() {}, warn() {}, debug() {}, error: (m: string) => { this.errors.push(m); }, close() {} };
    const whitelist = new Whitelist(this.config, { loadWhitelist: () => this.whitelist, saveWhitelist() {} }, { uuid: async () => null }, log);
    this.proxy = new ProxyCore(this.config, this.bus, this.tracker, new AuthManager(this.config, this.proxalDir), this.proxalDir, log as never, whitelist);
    this.proxy.on('proxyEvent', (e: ProxyEvent) => this.events.push(e));
    this.switcher = new ServerSwitcher(this.config, { save() {} } as never, this.proxy, this.tracker);
    await this.proxy.start();
    // The listener is up in offline mode, so test clients need no account.
    this.config.auth.offline = offline;
    return out;
  }

  join(username = 'Tester', port = this.port): Player {
    const player = createPlayer({
      host: '127.0.0.1', port, version: this.version, username, auth: 'offline', hideErrors: true, clientSettings: this.settings,
    }, this.account);
    player.got = [];
    player.kickedWith = null;
    player.on('packet', (data: Packet, meta: { name: string }) => player.got.push({ name: meta.name, data }));
    player.on('kick_disconnect', (d: Packet) => { player.kickedWith = JSON.stringify(d['reason']); });
    player.on('error', () => {});
    this.players.push(player);
    return player;
  }

  /** Joins and waits until the player is on a server. */
  async joinGame(username?: string): Promise<Player> {
    const player = this.join(username);
    await until(() => player.got.some(p => p.name === 'login'));
    return player;
  }

  eventTypes(): string[] { return this.events.map(e => e.type); }

  async stop(): Promise<void> {
    mc.createClient = realCreateClient;
    for (const p of this.players) p.end('');
    await wait(20);
    await this.proxy.close();
    for (const s of this.servers) s.close();
    fs.rmSync(path.dirname(this.proxalDir), { recursive: true, force: true });
  }
}

export async function until(check: () => boolean, ms = 4000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${check}`);
    await wait(5);
  }
}

/** What the player got to read, as JSON. */
export function components(player: Player): string[] {
  return player.got.filter(p => p.name === 'chat' || p.name === 'system_chat').map(({ data }) => {
    const content = data['message'] ?? data['content'];
    return typeof content === 'string' ? content : toJson(content);
  });
}

export function texts(player: Player): string[] {
  return components(player).map(json => (JSON.parse(json) as { text: string }).text);
}
