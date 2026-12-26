import * as path from 'path';
import * as fs from 'fs';
import type * as http from 'http';
import * as net from 'net';
import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import { ProxalConfig, ServerEntry, DEFAULT_CONFIG } from '../types/config';
import { PacketBus } from './PacketBus';
import { GameStateTracker } from './GameStateTracker';
import { AuthManager } from '../auth/AuthManager';
import { ProxyEvent } from '../types/events';
import { Logger } from '../utils/Logger';
import { Dialect, SUPPORTED } from './Dialect';
import { COMPRESSION, KEY_EXCHANGE_SINCE, acceptWithKeys, logInWithKeys } from './KeyExchange';
import type { Whitelist } from './Whitelist';
import { CommandSource, OutgoingThrottle, ThrottleStats } from './OutgoingThrottle';

const mc = require('minecraft-protocol') as typeof import('minecraft-protocol');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** The 1.8 client cannot read a frame of 2 MiB or more, so only a packet close to that is still packed. */
const NO_COMPRESSION = 2_000_000;

/**
 * Every s2c/c2s packet is chained through one serialised queue (see
 * startBridging) to preserve ordering, which means a single slow handler
 * stalls delivery to every entity at once — the rubber-banding a listener
 * would see is this queue backing up, not the network. This is the threshold
 * past which a packet's dispatch is worth knowing about.
 */
const SLOW_DISPATCH_MS = 30;
/** Caps how often the warning repeats, so a sustained stall logs once and not per packet. */
const SLOW_DISPATCH_WARN_COOLDOWN_MS = 5000;

/**
 * Offline mode takes the client's word for its name, and the name becomes a
 * folder that `/proxal reauth` deletes: ".." must never get that far.
 */
export const SAFE_USERNAME = /^[A-Za-z0-9_]{1,16}$/;

/** What a client tells about itself once, and a server it is moved to later wants to know as well. */
function isAboutClient(name: string, data: Record<string, unknown>): boolean {
  return name === 'settings' || (name === 'custom_payload' && data['channel'] === 'minecraft:brand');
}

/** What a client from 1.19 on says about its own signatures, while the server only knows those of Proxal. */
const OWN_SIGNATURES = new Set(['chat_session_update', 'message_acknowledgement', 'chat_preview']);

const PACK_PACKETS = new Set(['resource_pack_send', 'add_resource_pack', 'remove_resource_pack', 'resource_pack_receive']);

type McClient = ReturnType<typeof mc.createClient> & { state: string };
type HandshakingClient = EventEmitter & {
  protocolVersion: number;
  _supportFeature: unknown;
  state: string;
  write(name: string, data: Record<string, unknown>): void;
  end(reason: string, asJson: string): void;
};
type RelayedPacket = (data: Record<string, unknown>, meta: { state: string; name: string }, payload: Buffer, whole: Buffer) => void;

/**
 * Turns a packet into bytes first, so that a malformed one fails here, at whoever
 * made it, instead of inside minecraft-protocol, which ends the connection over it.
 * Everything takes this path: bytes and objects have separate queues in there and
 * could overtake each other.
 */
function writePacket(client: McClient, name: string, data: Record<string, unknown>): void {
  const { serializer } = client as unknown as { serializer: { createPacketBuffer(packet: object): Buffer } };
  const bytes = serializer.createPacketBuffer({ name, params: data });
  // What the library makes of a name it does not know. Only this one packet really looks like that.
  if (bytes.length === 1 && bytes[0] === 0 && name !== 'bundle_delimiter') throw new Error(`this version has no packet '${name}'`);
  client.writeRaw(bytes);
}

/** Where the player is, or is about to be. */
export interface Environment {
  /** Its name in the config. */
  server: string;
  host: string;
  /** The Minecraft version. */
  version: string;
}

/** Rejects a connect that was given up on, as opposed to one that failed. */
export class ConnectAbandonedError extends Error {}

export class ProxyCore extends EventEmitter {
  private config: ProxalConfig;
  private bus: PacketBus;
  private stateTracker: GameStateTracker;
  private authManager: AuthManager;
  private proxalDir: string;
  private log: Logger;

  private server: ReturnType<typeof mc.createServer> | null = null;
  private downstream: ReturnType<typeof mc.createClient> | null = null;
  private upstream: ReturnType<typeof mc.createClient> | null = null;

  private isBridging = false;
  /** Settles the connect still waiting for its login, if there is one. */
  private abandonConnect: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private inAuthWorld = false;
  /** Whether the client has been in a world since it connected. */
  private hasWorld = false;
  /** False from telling the client to change phase until it confirms that, when neither phase's packets would do. */
  private inPhase = true;
  private aboutClient = new Map<string, Record<string, unknown>>();
  /** How minecraft-protocol ends the configuration with the server, once the client agrees. */
  private finishConfiguration: (() => void) | null = null;
  /** And how it goes back to it, while a server wants that. */
  private reconfigure: (() => void) | null = null;
  /** Of the client that is, or was last, connected. */
  dialect = new Dialect();
  /** Ids of the server's keep-alives the client has yet to answer. */
  private pendingKeepAlives = new Set<string>();
  private forceReauth = false;
  private currentUsername: string | null = null;

  private faviconDataUri: string | null = null;

  private lastSlowDispatchWarnAt = 0;

  private throttle: OutgoingThrottle;

  /** The entry the current (or pending) upstream connection was opened for. */
  private currentEntry: ServerEntry | null = null;
  /** The last server that accepted a login: where a lost connection goes back to. */
  private lastEntry: ServerEntry | null = null;

  constructor(
    config: ProxalConfig,
    bus: PacketBus,
    stateTracker: GameStateTracker,
    authManager: AuthManager,
    proxalDir: string,
    log: Logger,
    private whitelist: Pick<Whitelist, 'admit'>,
  ) {
    super();
    // One per plugin subscription; more than ten is no leak.
    this.setMaxListeners(0);
    this.config = config;
    this.bus = bus;
    this.stateTracker = stateTracker;
    this.authManager = authManager;
    this.proxalDir = proxalDir;
    this.log = log;
    this.throttle = new OutgoingThrottle({
      // Falls back to the defaults so a config written before this section
      // existed still gets paced rather than silently unthrottled.
      getConfig: () => this.config.outgoing ?? DEFAULT_CONFIG.outgoing,
      send: (command: string) => this.speak(command),
      onDrop: (command, reason) => this.log.debug(`outgoing dropped (${reason}): ${command}`),
    });
  }

  /** Answers web requests on the Minecraft port with `web`: the one port the client is sure to reach. */
  serveWeb(web: http.Server, deadlineMs = 15_000): void {
    const listener = (this.server as unknown as { socketServer: net.Server }).socketServer;
    const deadlines = new WeakMap<object, NodeJS.Timeout>();
    // A WebSocket stays open. Whoever accepts it also closes the ones it refuses.
    web.on('upgrade', (_req, socket) => clearTimeout(deadlines.get(socket)));
    const [toMinecraft] = listener.listeners('connection') as Array<(socket: net.Socket) => void>;
    listener.removeAllListeners('connection');
    listener.on('connection', (socket: net.Socket) => {
      // Nobody else listens yet, and an unheard `error` ends the process.
      const ignore = (): void => {};
      socket.on('error', ignore);
      // For the first byte, and for a web request as a whole: a http.Server that
      // is not listening itself never enforces its own timeouts.
      const deadline = setTimeout(() => socket.destroy(), deadlineMs);
      deadlines.set(socket, deadline);
      socket.once('close', () => clearTimeout(deadline));
      socket.once('data', (first: Buffer) => {
        socket.pause();
        socket.unshift(first);
        // A Minecraft handshake has a zero packet id where this has its E.
        if (first.toString('latin1', 0, 2) === 'GE') {
          web.emit('connection', socket);
        } else {
          clearTimeout(deadline); // minecraft-protocol has a login timeout of its own.
          toMinecraft!.call(listener, socket);
        }
        socket.off('error', ignore);
        process.nextTick(() => socket.resume());
      });
    });
  }

  /**
   * `host:port` as the player entered it, or null without a client. Not our own
   * address: behind a container or a port forward the client cannot reach that.
   */
  getClientEndpoint(): string | null {
    const client = this.downstream as unknown as { serverHost?: string; serverPort?: number } | null;
    // Forge appends its marker behind a NUL, a DNS lookup may leave a trailing dot.
    const host = client?.serverHost?.split('\0')[0]!.replace(/\.$/, '');
    if (!host) return null;
    return `${net.isIPv6(host) ? `[${host}]` : host}:${client!.serverPort}`;
  }

  /** Everyone in the tab list, without the filler rows servers put there. */
  getPlayerNames(): string[] {
    return [...this.stateTracker.state.tabList.values()].map(entry => entry.name).filter(name => /^\w+$/.test(name));
  }

  setFavicon(dataUri: string | null): void {
    this.faviconDataUri = dataUri;
  }

  async start(): Promise<void> {
    const serverOpts: Record<string, unknown> = {
      'online-mode': !this.config.auth.offline,
      // The client's own, as long as it is one Proxal knows.
      version: false,
      fallbackVersion: new Dialect().version,
      port: this.config.listenPort,
      host: this.config.listenHost,
      motd: this.config.motd.replaceAll('{server}', this.config.defaultServer),
      maxPlayers: this.config.maxPlayers,
      // Would check signatures that are none of the server's, and end the connection over them.
      beforeLogin: (client: { supportFeature(name: string): boolean }) => {
        const { supportFeature } = client;
        client.supportFeature = name => name !== 'signedChat' && name !== 'chainedChatWithHashing' && supportFeature(name);
      },
      beforePing: (response: { version: object; players: { online: number } }, { protocolVersion }: { protocolVersion: number }) => {
        // Shown in place of the player count when the number is not the client's.
        if (!Dialect.supports(protocolVersion)) response.version = { name: `Proxal ${SUPPORTED}`, protocol: -1 };
        const count = this.config.onlineCount;
        if (count !== 'real') response.players.online = count === 'zero' ? 0 : count;
        return response;
      },
    };

    if (this.faviconDataUri) {
      serverOpts['favicon'] = this.faviconDataUri;
    }

    this.server = mc.createServer(serverOpts as Parameters<typeof mc.createServer>[0]);

    (this.server as unknown as EventEmitter).on('connection', (client: HandshakingClient) => {
      client.once('set_protocol', ({ protocolVersion, nextState }) => {
        if (Dialect.supports(protocolVersion)) {
          // Set from the newest version, and decides what a kick message looks like.
          client._supportFeature = require('minecraft-data')(protocolVersion).supportFeature;
          const refuse = (err: Error): void => {
            this.log.warn(`A login was refused: ${err.message}`);
            client.end('Invalid login', JSON.stringify({ text: 'Invalid login' }));
          };
          // Missing in minecraft-protocol. Without the first a client from 1.20.5 on does not prove
          // who it is, the others are new in the packets of 26.2 and 26.4.
          const { write } = client;
          client.write = (name, data) => write.call(client, name, name === 'encryption_begin' ? { ...data, shouldAuthenticate: true }
            : name === 'success' ? { ...data, sessionId: randomUUID(), options: COMPRESSION } : data);
          if (protocolVersion >= KEY_EXCHANGE_SINCE) {
            const server = this.server as unknown as Parameters<typeof acceptWithKeys>[1] & { options: Record<string, unknown> };
            acceptWithKeys(client as never, server, () => server.options['online-mode'] === true, refuse);
            return;
          }
          // minecraft-protocol throws over a secret of the wrong length, or a signature from
          // a client without a key. Nobody has to be logged in to get that far.
          client.on('packet', (data: object, meta: { name: string }) => {
            if (meta.name !== 'encryption_begin') return;
            const [check] = client.listeners('encryption_begin') as Array<(data: object) => void>;
            client.removeAllListeners('encryption_begin');
            try {
              check?.(data);
            } catch (err) {
              refuse(err as Error);
            }
          });
        } else if (nextState !== 1) {
          // Its login may have come along already.
          client.removeAllListeners('login_start');
          const text = `Proxal works with Minecraft ${SUPPORTED}, and this is another version.`;
          client.end(text, JSON.stringify({ text }));
        }
      });
    });

    this.server.on('login', (client: ReturnType<typeof mc.createClient>) => {
      if (!new Dialect((client as unknown as HandshakingClient).protocolVersion).configures) {
        this.handleClientLogin(client);
        return;
      }
      // minecraft-protocol would describe a world of its own. The one of the server is to come.
      client.removeAllListeners('login_acknowledged');
      client.once('login_acknowledged', () => {
        client.state = 'configuration' as never;
        this.handleClientLogin(client);
      });
    });

    return new Promise<void>((resolve) => {
      (this.server as unknown as { on: (event: string, cb: () => void) => void })
        .on('listening', () => resolve());
    });
  }

  private handleClientLogin(client: ReturnType<typeof mc.createClient>): void {
    const username = (client as unknown as { username: string }).username ?? '';
    const clientAddr = (client as unknown as { socket: { remoteAddress: string } }).socket?.remoteAddress ?? 'unknown';
    // First, so that a client turned away below cannot fail unheard either.
    client.on('error', (err: Error) => {
      this.log.error(`Client error (${clientAddr}): ${err.stack ?? err.message}`);
    });
    if (this.config.auth.offline && !SAFE_USERNAME.test(username)) {
      this.kick(client, 'Invalid username');
      return;
    }
    if (!this.whitelist.admit(username, (client as unknown as { uuid: string }).uuid)) {
      this.log.warn(`${username} (${clientAddr}) is not on the whitelist and was turned away`);
      this.kick(client, 'You are not on the whitelist');
      return;
    }
    // One session at a time. The same player coming back replaces their old
    // connection, which may well be a dead one that has not timed out yet.
    const previous = this.downstream;
    if (previous) {
      if (username.toLowerCase() !== this.currentUsername?.toLowerCase()) {
        this.kick(client, `Proxal is already in use by ${this.currentUsername}`);
        return;
      }
      this.dropClient('replaced by a new login');
      this.kick(previous, 'You logged in from another location');
    }
    this.downstream = client;
    this.currentUsername = username;
    this.hasWorld = false;
    this.inPhase = true;
    this.aboutClient.clear();
    this.dialect = new Dialect((client as unknown as HandshakingClient).protocolVersion);
    this.stateTracker.is18 = this.dialect.is18;
    client.on('end', () => {
      if (this.downstream === client) this.dropClient('client disconnected');
    });
    // Later versions settle that before the login.
    if (LOOPBACK.has(clientAddr) && this.dialect.is18) {
      // Packing chunks for a client on this computer only holds up what is queued behind them.
      client.write('set_compression', { threshold: NO_COMPRESSION });
      // Not through the client's own setter: that one sets a field the compressor never reads.
      (client as unknown as { compressor: { compressionThreshold: number } }).compressor.compressionThreshold = NO_COMPRESSION;
    }
    this.relayClient(client);
    this.emit('proxyEvent', { type: 'connect', clientAddress: clientAddr } as ProxyEvent);

    const defaultServer = this.config.servers.find(s => s.name === this.config.defaultServer)
      ?? this.config.servers[0];

    if (!defaultServer) {
      this.kick(client, 'No servers configured');
      return;
    }

    if (this.config.auth.offline) {
      this.authManager.getSession().then((session) => {
        // The session took a moment; the player may be gone by now.
        if (this.downstream !== client) return;
        this.connectUpstream({ ...defaultServer }, session).catch((err) => {
          if (err instanceof ConnectAbandonedError) return;
          this.kick(client, `Connection failed: ${(err as Error).message}`);
        });
      }).catch((err) => {
        this.kick(client, `Auth failed: ${(err as Error).message}`);
      });
    } else {
      this.connectUpstream({ ...defaultServer }).catch((err) => {
        if (err instanceof ConnectAbandonedError) return;
        this.kick(client, `Connection failed: ${(err as Error).message}`);
      });
    }

  }

  private kick(client: ReturnType<typeof mc.createClient>, reason: string): void {
    // The one phase for which client.end() has no words.
    if (client.state as string === 'configuration') {
      const { protocolVersion } = client as unknown as HandshakingClient;
      client.write('disconnect', { reason: new Dialect(protocolVersion).text(JSON.stringify({ text: reason })) });
    }
    client.end(reason);
  }

  /** Ends the current client's session: nothing of it may reach the next one. */
  private dropClient(reason: string): void {
    this.downstream = null;
    this.currentEntry = null;
    this.inAuthWorld = false;
    this.lastEntry = null;
    this.cancelReconnect();
    this.disconnectUpstream();
    this.emit('proxyEvent', { type: 'disconnect', reason } as ProxyEvent);
  }

  triggerReauth(): void {
    if (this.currentUsername && SAFE_USERNAME.test(this.currentUsername)) {
      const cacheDir = path.join(this.proxalDir, 'auth_cache', this.currentUsername);
      if (fs.existsSync(cacheDir)) {
        fs.rmSync(cacheDir, { recursive: true, force: true });
      }
    }
    this.forceReauth = true;
    if (this.downstream) this.kick(this.downstream, 'Cache cleared. Reconnect to re-authenticate.');
  }

  /** Opens a connection somebody asked for, in place of any other, open or still pending. */
  async connectUpstream(entry: ServerEntry, session?: Awaited<ReturnType<AuthManager['getSession']>>): Promise<void> {
    this.cancelReconnect();
    return this.openUpstream(entry, session);
  }

  private async openUpstream(entry: ServerEntry, session?: Awaited<ReturnType<AuthManager['getSession']>>): Promise<void> {
    this.disconnectUpstream();
    this.currentEntry = entry;
    // Before the connection is opened, so that no plugin that is not meant for
    // this server gets to see a packet of it.
    this.emit('proxyEvent', { type: 'connecting', server: entry.name, host: entry.host } as ProxyEvent);

    const isOffline = this.config.auth.offline;

    if (isOffline) {
      const sess = session ?? await this.authManager.getSession();
      return this._connectUpstreamWithSession(entry, sess);
    }

    return this._connectUpstreamOnline(entry);
  }

  private async _connectUpstreamWithSession(entry: ServerEntry, sess: Awaited<ReturnType<AuthManager['getSession']>>): Promise<void> {
    const options = {
      host: entry.host,
      port: entry.port,
      version: this.dialect.version,
      username: sess.selectedProfile.name,
      auth: 'offline',
      keepAlive: false,
    } as Parameters<typeof mc.createClient>[0];

    return this.loginUpstream(mc.createClient(options), options);
  }

  private _connectUpstreamOnline(entry: ServerEntry): Promise<void> {
    const username = this.currentUsername ?? this.config.auth.username;
    const profilesFolder = path.join(this.proxalDir, 'auth_cache', username);
    const forceRefresh = this.forceReauth;
    this.forceReauth = false;

    const options = {
      host: entry.host,
      port: entry.port,
      version: this.dialect.version,
      username,
      auth: 'microsoft',
      profilesFolder,
      forceRefresh,
      keepAlive: false,
      onMsaCode: (data: unknown) => {
        if (this.upstream !== upstreamClient) return; // the player left meanwhile
        this.spawnAuthWorld(data as Parameters<typeof this.spawnAuthWorld>[0]);
      },
    } as Parameters<typeof mc.createClient>[0];
    const upstreamClient: ReturnType<typeof mc.createClient> = mc.createClient(options);

    return this.loginUpstream(upstreamClient, options);
  }

  /**
   * Resolves once the server has accepted the login. The relay is attached
   * before that, because the packets right behind the login usually arrive in
   * the same read, ahead of anything that waits on this promise.
   */
  private loginUpstream(upstream: ReturnType<typeof mc.createClient>, options: object): Promise<void> {
    this.upstream = upstream;
    if (this.dialect.exchangesKeys) logInWithKeys(upstream as never, options);
    // The first one is minecraft-protocol's, and tells the server how Proxal signs chat.
    const [openChat] = upstream.listeners('login') as Array<(login: object) => void>;
    this.startBridging(upstream, openChat);
    return new Promise<void>((resolve, reject) => {
      this.abandonConnect = () => reject(new ConnectAbandonedError('Connection abandoned'));
      upstream.once('login', () => resolve());
      upstream.once('error', reject);
      upstream.once('end', () => reject(new Error('Upstream disconnected before login')));
    });
  }

  /** The sign-in screen has done its job: the player has to rejoin with the new token. */
  private finishAuthWorld(): void {
    this.inAuthWorld = false;
    this.emit('proxyEvent', {
      type: 'authComplete',
      username: this.currentUsername ?? '',
    } as ProxyEvent);
    this.downstream?.end('Authentication successful! Please reconnect.');
  }

  private spawnAuthWorld(data: { verification_uri?: string; verificationUri?: string; user_code?: string; userCode?: string }): void {
    this.inAuthWorld = true;
    const client = this.downstream!;
    const uri = data.verification_uri ?? data.verificationUri ?? '';
    const code = data.user_code ?? data.userCode ?? '';

    // The code is shown in-game, but anything watching the event stream — the
    // dashboard, a plugin — can put it somewhere the player is actually looking.
    this.emit('proxyEvent', { type: 'authRequired', userCode: code, verificationUri: uri } as ProxyEvent);

    if (!this.dialect.is18) {
      // The sign-in goes on without the player, and what it yields is kept for their return.
      this.kick(client, `Microsoft sign-in required. Open ${uri} and enter the code ${code}, then join again.`);
      return;
    }

    client.write('login', {
      entityId: 1,
      gameMode: 1,
      dimension: 0,
      difficulty: 0,
      maxPlayers: 1,
      levelType: 'flat',
      reducedDebugInfo: false,
    });
    client.write('position', {
      x: 0.5, y: 64, z: 0.5,
      yaw: 0, pitch: 0,
      flags: 0,
    });

    const prefix = `${this.config.chat.color}${this.config.chat.prefix} `;
    const sendChat = (msg: string): void => {
      client.write('chat', {
        message: JSON.stringify({ text: msg }),
        position: 0,
      });
    };
    sendChat(`${prefix}§eMicrosoft authentication required.`);
    sendChat(`${prefix}§7Visit: §b${uri}`);
    sendChat(`${prefix}§7Enter code: §e${code}`);
    sendChat(`${prefix}§7Opening browser...`);

    import('open').then(({ default: open }) => open(uri)).catch(() => {});
  }

  /**
   * Both relay directions copy the packet the moment it arrives, before any
   * `await`. minecraft-protocol emits `packet` first and the named event right
   * after, and its pluginChannels plugin rewrites `packet.data` in place on that
   * named event for every channel it registered — REGISTER/UNREGISTER always
   * among them. Since relaying is queued onto a microtask, reading the original
   * object later yields the rewritten value: a string array where the wire
   * format wants a rest-buffer, which the far serializer rejects and which costs
   * the player their connection. The copy pins the fields as they were parsed.
   */
  /** Flags a dispatch that ran long enough to have delayed every packet behind it. */
  private warnIfSlow(direction: 's2c' | 'c2s', name: string, startedAt: number): void {
    const elapsed = Date.now() - startedAt;
    if (elapsed < SLOW_DISPATCH_MS) return;
    // A handler that tore the bridge down — /proxal server, a reauth — held no
    // queue worth warning about: the packets behind it are not delayed, they
    // belong to a connection that no longer exists. Building the replacement
    // client costs over 100ms of synchronous work inside minecraft-protocol
    // on its own, so without this every server switch reports itself as a
    // stall and buries the warnings that mean something.
    if (!this.isBridging) return;
    const now = Date.now();
    if (now - this.lastSlowDispatchWarnAt < SLOW_DISPATCH_WARN_COOLDOWN_MS) return;
    this.lastSlowDispatchWarnAt = now;
    this.log.warn(`slow packet dispatch: ${direction} '${name}' took ${elapsed}ms — every queued packet behind it was delayed`);
  }

  private startBridging(upstream: ReturnType<typeof mc.createClient>, openChat?: (login: object) => void): void {
    let s2cQueue = Promise.resolve();
    (upstream as unknown as EventEmitter).on('state', (state: string) => {
      if (state !== 'configuration') return;
      this.keepInLine(upstream);
      for (const [name, data] of this.aboutClient) upstream.write(name, data);
      // Right after this minecraft-protocol sends settings it made up, which would replace the player's own.
      const { write } = upstream;
      upstream.write = (name, data) => { if (name !== 'settings') write(name, data); };
    });

    // s2c: upstream → downstream (serialized to preserve packet order)
    const onPacket: RelayedPacket = (raw, meta, _payload, whole) => {
      if (meta.state === 'configuration') {
        // Whether to go on is up to the client, and what it knows as well.
        upstream.removeAllListeners('select_known_packs');
        upstream.removeAllListeners('code_of_conduct');
        const [finish] = upstream.listeners('finish_configuration') as Array<() => void>;
        if (finish) this.finishConfiguration = finish;
        upstream.removeAllListeners('finish_configuration');
        const configuring = { ...raw };
        s2cQueue = s2cQueue.then(() => this.relayConfiguration(upstream, meta.name, configuring, whole)).catch((err: Error) => {
          this.log.error(`s2c configuration error (${meta.name}): ${err.message}`);
        });
        return;
      }
      // The handshake is between Proxal and the server; the client had its own.
      if (meta.state !== 'play') return;
      if (!this.isBridging) {
        if (meta.name !== 'login') return;
        if (this.inAuthWorld) {
          this.finishAuthWorld();
          return;
        }
        this.isBridging = true;
        if (this.dialect.signsChat) this.leaveChatToUs(upstream);
        this.lastEntry = this.currentEntry;
      } else if (meta.name === 'login' && this.dialect.signsChat) {
        // A network has moved the player on. To the server behind it nobody has said anything yet.
        const chat = upstream as unknown as { _lastSeenMessages: { constructor: new () => object }; _lastChatSignature: null };
        chat._lastSeenMessages = new chat._lastSeenMessages.constructor() as never;
        chat._lastChatSignature = null;
        openChat?.(raw);
      }
      const data = { ...raw };
      if (meta.name === 'keep_alive') this.pendingKeepAlives.add(String(data['keepAliveId']));
      s2cQueue = s2cQueue.then(async () => {
        if (!this.isBridging || this.upstream !== upstream) return;
        if (!this.clientPlays) await this.bringClientTo('play');
        if (this.upstream !== upstream) return;
        const out = await this.process('s2c', meta.name, data, whole, upstream, () => this.downstream);
        if (!out || this.upstream !== upstream) return;
        this.downstream?.writeRaw(out);
        if (meta.name === 'start_configuration') {
          [this.reconfigure = null] = upstream.listeners('start_configuration') as Array<() => void>;
          this.inPhase = false;
        }
        if (meta.name !== 'login') return;
        if (this.hasWorld && !this.dialect.is18 && !this.dialect.configures) for (const respawn of this.dialect.respawnsAfter(data)) this.sendToClient('respawn', respawn);
        this.hasWorld = true;
      }).catch((err: Error) => {
        this.log.error(`s2c dispatch error (${meta.name}): ${err.message}`);
      });
    };
    upstream.on('packet', onPacket as never);

    // Before the login a failure belongs to whoever is awaiting the connect.
    upstream.on('error', (err: Error) => {
      if (!this.isBridging) return;
      this.log.error(`Upstream error: ${err.stack ?? err.message}`);
      this.handleUpstreamError(`Upstream error: ${err.message}`);
    });

    upstream.on('end', () => {
      if (!this.isBridging) return;
      this.handleUpstreamError('Upstream connection closed');
    });
  }

  /** Whether packets of the game make sense to the client at the moment. */
  private get clientPlays(): boolean {
    return !this.dialect.configures || (this.inPhase && this.downstream?.state as string === 'play');
  }

  private get serverPlays(): boolean {
    return !this.dialect.configures || (!this.reconfigure && this.upstream?.state as string === 'play');
  }

  private async relayConfiguration(upstream: McClient, name: string, data: Record<string, unknown>, whole: Buffer): Promise<void> {
    if (this.upstream !== upstream) return;
    // On a switch the player can still go back. Ends like any other login that was refused.
    if (name === 'disconnect' && this.hasWorld && !this.isBridging) {
      upstream.end();
      return;
    }
    await this.bringClientTo('configuration');
    if (this.upstream !== upstream || !await this.passesPack('s2c', name, data) || this.upstream !== upstream) return;
    this.downstream?.writeRaw(whole);
    if (name === 'finish_configuration') this.inPhase = false;
  }

  /** Into the phase the server is in, which another one than the last may be the first to have. */
  private async bringClientTo(phase: 'configuration' | 'play'): Promise<void> {
    const client = this.downstream as McClient | null;
    if (!client || client.ended || (this.inPhase && client.state === phase)) return;
    if (this.inPhase && phase === 'configuration') {
      writePacket(client, 'start_configuration', {});
      this.inPhase = false;
    }
    await new Promise<void>((resolve) => {
      client.once('phase' as never, resolve as never);
      client.once('end', () => resolve());
    });
    if (this.downstream === client) await this.bringClientTo(phase);
  }

  /** The client has confirmed the change. Right away, because its next packet is of the new phase. */
  private clientChanged(client: McClient, phase: 'configuration' | 'play'): void {
    client.state = phase as never;
    this.inPhase = true;
    // It would start another round of keep-alives each time.
    if (phase === 'play') client.removeAllListeners('state');
    client.emit('phase' as never);
  }

  /**
   * c2s: downstream → upstream (serialized to preserve packet order). Attached
   * once per client and not per upstream: a second listener after a server
   * switch would send every packet twice.
   */
  private relayClient(client: ReturnType<typeof mc.createClient>): void {
    let queue = Promise.resolve();
    if (this.dialect.configures) {
      // The keep-alives of minecraft-protocol do not know about the moments in between.
      const { write } = client;
      client.write = (name, data) => { if (this.inPhase || this.downstream !== client) write.call(client, name, data); };
    }
    const onPacket: RelayedPacket = (raw, meta, _payload, whole) => {
      const data = { ...raw };
      if (this.downstream === client && this.dialect.configures) {
        if (isAboutClient(meta.name, data)) this.aboutClient.set(meta.name, data);
        if (meta.name === 'configuration_acknowledged' || meta.name === 'finish_configuration') {
          // Only in answer to what it was told.
          if (this.inPhase) return;
          this.clientChanged(client as McClient, meta.name === 'finish_configuration' ? 'play' : 'configuration');
        }
        if (meta.state === 'configuration' || meta.name === 'configuration_acknowledged') {
          queue = queue.then(() => this.answerConfiguration(client, meta.name, data, whole)).catch((err: Error) => {
            this.log.error(`c2s configuration error (${meta.name}): ${err.message}`);
          });
          return;
        }
      }
      queue = queue.then(async () => {
        if (this.downstream !== client || meta.state !== 'play') return;
        // With no server to talk to, Proxal's own commands are the way back to one.
        const typed = meta.name === 'chat' ? String(data['message']) : this.dialect.readChat('c2s', meta.name, data)?.message;
        if (!this.isBridging && !(typed && /^\/proxal(\s|$)/.test(typed))) return;
        // Proxal's own listener pings the client as well, to notice a dead one while
        // no server is attached. The server never asked for those answers.
        if (meta.name === 'keep_alive' && !this.pendingKeepAlives.delete(String(data['keepAliveId']))) return;
        const out = await this.process('c2s', meta.name, data, whole, client, () => this.upstream);
        if (out && this.isBridging && this.downstream === client) this.upstream?.writeRaw(out);
      }).catch((err: Error) => {
        this.log.error(`c2s dispatch error (${meta.name}): ${err.message}`);
      });
    };
    client.on('packet', onPacket as never);
  }

  /**
   * Resource packs are offered and answered in both phases, so whoever follows them
   * hears of it here as well. False when somebody blocked the packet.
   */
  private async passesPack(direction: 's2c' | 'c2s', name: string, data: Record<string, unknown>): Promise<boolean> {
    if (!PACK_PACKETS.has(name)) return true;
    const event = this.bus.createEvent(direction, name, data);
    await this.bus.dispatch(event, false);
    return !event.cancelled;
  }

  private async answerConfiguration(client: McClient | ReturnType<typeof mc.createClient>, name: string, data: Record<string, unknown>, whole: Buffer): Promise<void> {
    if (this.downstream !== client) return;
    if (PACK_PACKETS.has(name) && (!await this.passesPack('c2s', name, data) || this.downstream !== client)) return;
    if (name === 'configuration_acknowledged') {
      // Not when it was Proxal that asked for it.
      this.reconfigure?.();
      this.reconfigure = null;
      return;
    }
    // Without a server yet. What the client says about itself is kept for it.
    if (this.upstream?.state as string !== 'configuration') return;
    if (name === 'keep_alive' && !this.pendingKeepAlives.delete(String(data['keepAliveId']))) return;
    if (name === 'finish_configuration') this.finishConfiguration?.();
    else this.upstream!.writeRaw(whole);
  }

  /**
   * Takes a packet past every handler. Returns the bytes to send on: the very ones
   * that came in, unless somebody could have changed them. Null to send nothing.
   */
  private async process(
    direction: 's2c' | 'c2s', name: string, data: Record<string, unknown>, whole: Buffer, from: McClient, to: () => McClient | null,
  ): Promise<Buffer | null> {
    const started = Date.now();
    const bytes = this.bus.dispatchRaw(direction, name, whole);
    if (!bytes) return null;
    if (bytes !== whole) {
      const { deserializer } = from as unknown as { deserializer: { parsePacketBuffer(b: Buffer): { data: { name: string; params: Record<string, unknown> } } } };
      ({ name, params: data } = deserializer.parsePacketBuffer(bytes).data);
    }
    const pack = (packet: string, params: Record<string, unknown>): Buffer | null => {
      const { serializer } = (to() ?? {}) as unknown as { serializer?: { createPacketBuffer(packet: object): Buffer } };
      return serializer?.createPacketBuffer({ name: packet, params }) ?? null;
    };

    let out: Buffer | null = bytes;
    if (this.bus.hasHandlers(direction, name)) {
      const event = this.bus.createEvent(direction, name, data);
      const changed = await this.bus.dispatch(event);
      this.warnIfSlow(direction, name, started);
      if (event.cancelled) return null;
      if (changed) {
        data = event.data;
        out = pack(name, data);
      }
    }
    if (direction === 'c2s' && this.dialect.signsChat && OWN_SIGNATURES.has(name)) return null;

    // Chat under one name for everyone, whatever this version calls it.
    const line = this.dialect.readChat(direction, name, data);
    if (!line) return out;
    const { fixed, ...said } = line;
    const event = this.bus.createEvent(direction, 'chat', { ...said } as Record<string, unknown>, !fixed);
    await this.bus.dispatch(event, false);
    this.warnIfSlow(direction, name, started);
    if (event.cancelled) return null;
    if (direction === 'c2s') {
      if (this.isBridging) this.speak(String(event.data['message']));
      return null;
    }
    const same = event.data['message'] === said.message && event.data['position'] === said.position;
    return same || fixed ? out : pack(...this.dialect.forClient('chat', event.data));
  }

  /** Says something to the server, signed if the version wants that. */
  private speak(message: string): void {
    if (!this.upstream || !this.serverPlays) return;
    if (this.dialect.signsChat) (this.upstream as unknown as { chat(message: string): void }).chat(message);
    else writePacket(this.upstream, 'chat', { message });
  }

  /** minecraft-protocol writes in between the packets passed on, and has to stay in line with them. */
  private keepInLine(upstream: McClient): void {
    upstream.write = (name, data) => {
      try {
        // Counted in the wrong order by minecraft-protocol, and zero stands for not counted.
        writePacket(upstream, name, 'checksum' in data ? { ...data, checksum: 0 } : data);
      } catch (err) {
        this.log.error(`Could not send '${name}' to the server: ${(err as Error).message}`);
      }
    };
  }

  /** From 1.19 on minecraft-protocol keeps up the signed chat with the server. This leaves it at that. */
  private leaveChatToUs(upstream: McClient): void {
    this.keepInLine(upstream);
    // It also checks what the others signed, which is up to the client, and throws
    // while it does. Without the keys of anybody there is nothing to check.
    upstream.removeAllListeners('player_info');
    upstream.removeAllListeners('hide_message');
  }

  private handleUpstreamError(reason: string): void {
    // Retired here, so an `end` following its `error` is not a second loss, and
    // a connection that only had a bad packet does not live on beside the next.
    this.disconnectUpstream();
    if (!this.downstream) return;

    const prefix = `${this.config.chat.color}${this.config.chat.prefix} `;
    this.sendToClient('chat', {
      message: JSON.stringify({ text: `${prefix}§c${reason}` }),
      position: 0,
    });

    if (this.config.reconnect.enabled && this.lastEntry) {
      this.attemptReconnect(this.lastEntry, 0);
    } else {
      this.emit('proxyEvent', { type: 'disconnect', reason } as ProxyEvent);
    }
  }

  /** For a switch that failed: goes back to where the player came from. */
  returnToLastServer(): void {
    if (this.downstream && this.lastEntry) this.attemptReconnect(this.lastEntry, 0);
  }

  private attemptReconnect(entry: ServerEntry, attempt: number): void {
    if (!this.downstream) return;
    const prefix = `${this.config.chat.color}${this.config.chat.prefix} `;
    const say = (text: string): void => this.sendToClient('chat', {
      message: JSON.stringify({ text: `${prefix}${text}` }),
      position: 0,
    });

    if (attempt >= this.config.reconnect.maxAttempts) {
      say('§cConnection lost — all retries failed. §7Use §f/proxal server <name>§7 to try again.');
      this.emit('proxyEvent', { type: 'disconnect', reason: 'All retries failed' } as ProxyEvent);
      // On its way into a world it can neither read that nor type.
      if (!this.clientPlays) this.kick(this.downstream, 'Connection lost');
      return;
    }

    const delay = Math.min(
      this.config.reconnect.initialDelayMs * Math.pow(2, attempt),
      30_000,
    );
    say(`§eReconnecting... (${attempt + 1}/${this.config.reconnect.maxAttempts})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openUpstream(entry).catch((err) => {
        // Abandoned means the player left or picked a server themselves.
        if (!(err instanceof ConnectAbandonedError)) this.attemptReconnect(entry, attempt + 1);
      });
    }, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnectUpstream(): void {
    // Dropped whether or not there is an upstream left to drop: a queued
    // command belongs to the connection that decided it, and must not be
    // replayed into the next login as a burst.
    this.throttle.clear();
    this.isBridging = false;
    this.abandonConnect?.();
    this.abandonConnect = null;
    this.pendingKeepAlives.clear();
    this.finishConfiguration = null;
    this.reconfigure = null;
    this.forgetServerState();
    const upstream = this.upstream;
    if (!upstream) return;
    this.upstream = null;
    upstream.removeAllListeners();
    // It can still fail, and an unheard `error` ends the process. It can also
    // still open: a sign-in that finishes late connects on its own.
    upstream.on('error', () => {});
    upstream.on('connect', () => upstream.end());
    upstream.end();
  }

  /**
   * The client drops its world, teams and scoreboard on the next login, but
   * keeps its tab list and boss bars, so those have to be taken out by hand.
   */
  private forgetServerState(): void {
    const rows = [...this.stateTracker.state.tabList.keys()].map(uuid => ({ uuid }));
    if (rows.length > 0) this.sendToClient('player_info', { action: 'remove_player', data: rows });
    for (const entityUUID of this.stateTracker.bossBars) this.sendToClient('boss_bar', { entityUUID, action: 1 });
    this.stateTracker.reset();
  }

  pauseBridging(): void {
    this.isBridging = false;
  }

  resumeBridging(): void {
    this.isBridging = true;
  }

  /** For Proxal itself: a packet that cannot be sent is logged, and nothing else suffers from it. */
  sendToClient(name: string, data: Record<string, unknown>): void {
    try {
      this.deliverToClient(name, data);
    } catch (err) {
      this.log.error(`Could not send '${name}' to the client: ${(err as Error).message}`);
    }
  }

  /** Throws when the packet does not fit the protocol. Chat, titles, resource packs and leaving the tab list are as in 1.8 on every version. */
  deliverToClient(name: string, data: Record<string, unknown>): void {
    if (!this.downstream || !this.clientPlays) return;
    writePacket(this.downstream, ...this.dialect.forClient(name, data));
    // Proxal's own lines never cross the bus, so this is where the dashboard hears of them.
    if (name === 'chat') this.emit('ownChat', data);
  }

  /** The account that is playing. Unlike a name it never changes hands. In offline mode it only stands for the name. */
  getPlayerId(): string | null {
    return (this.downstream as unknown as { uuid?: string } | null)?.uuid ?? null;
  }

  /** The name the connected client actually logged in with, once it has. */
  getUsername(): string | null {
    return this.currentUsername;
  }

  /** The configured name of the server we are connected to, if any. */
  getServerName(): string | null {
    return this.currentEntry?.name ?? null;
  }

  /**
   * Writes a packet upstream on Proxal's behalf. Chat packets — which is how
   * every command is sent — are paced by the outgoing throttle so Proxal's own
   * traffic cannot arrive as a burst the server reads as spam; see
   * OutgoingThrottle. Everything else goes straight out.
   *
   * `source` is 'auto' by default. Pass 'user' for something the player typed,
   * so it is never dropped as a duplicate.
   */
  sendToServer(name: string, data: Record<string, unknown>, source: CommandSource = 'auto', owner = ''): void {
    // Before the login is through, a play packet would only break the handshake.
    if (!this.isBridging || !this.serverPlays) return;
    const message = data['message'];
    if (name !== 'chat' || typeof message !== 'string') {
      if (this.upstream) writePacket(this.upstream, name, data);
      return;
    }
    this.throttle.submit(message, source, owner);
  }

  /**
   * Bytes as they go on the wire, without the length. Read once before they are
   * sent: this throws when they are no packet, which would end the connection.
   */
  sendRaw(to: 'client' | 'server', packet: Buffer): void {
    if (!this.downstream || !this.upstream || !this.isBridging || !this.clientPlays || !this.serverPlays) return;
    // Each end only knows how to read what the other one sends.
    const [target, reader] = to === 'client' ? [this.downstream, this.upstream] : [this.upstream, this.downstream];
    const { deserializer } = reader as unknown as { deserializer: { parsePacketBuffer(b: Buffer): { data: { name: string } } } };
    const { name } = deserializer.parsePacketBuffer(packet).data;
    if (to === 'server' && name.startsWith('chat')) throw new Error('chat and commands go through server.command, which paces them');
    target.writeRaw(packet);
  }

  /** Forgets the commands a plugin still had waiting. */
  dropCommandsOf(owner: string): void {
    this.throttle.drop(owner);
  }

  /** Null without a client. */
  getEnvironment(): Environment | null {
    if (!this.downstream || !this.currentEntry) return null;
    return { server: this.currentEntry.name, host: this.currentEntry.host, version: this.dialect.version };
  }

  /** Queue depth and drop counts, for `/proxal` diagnostics. */
  getOutgoingStats(): ThrottleStats {
    return this.throttle.stats();
  }

  /** Resolves once the port is free, or after a second if a socket lingers. */
  async close(): Promise<void> {
    this.cancelReconnect();
    this.disconnectUpstream();
    const server = this.server as unknown as (EventEmitter & { close(): void }) | null;
    if (!server) return;
    this.server = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      // minecraft-protocol's close() takes no callback; it only emits this.
      server.once('close', () => { clearTimeout(timer); resolve(); });
      server.close();
    });
  }
}
