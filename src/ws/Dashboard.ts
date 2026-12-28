import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import type { Duplex } from 'stream';
import WebSocket, { WebSocketServer } from 'ws';
import { ProxyEvent } from '../types/events';
import { VERSION } from '../constants';

/**
 * All that is ever served. A fixed list, because the folder can also hold
 * token.js, which must not leave this machine.
 */
const FILES: Record<string, string> = {
  '/': 'index.html',
  '/icon.svg': 'icon.svg',
  '/dashboard.css': 'dashboard.css',
  '/dashboard.js': 'dashboard.js',
  '/design/proxal.css': 'design/proxal.css',
  '/design/icons.css': 'design/icons.css',
  '/design/portal.js': 'design/portal.js',
  '/design/fonts/monocraft-latin-400-normal.woff2': 'design/fonts/monocraft-latin-400-normal.woff2',
  '/design/fonts/monocraft-latin-700-normal.woff2': 'design/fonts/monocraft-latin-700-normal.woff2',
  '/design/fonts/OFL.txt': 'design/fonts/OFL.txt',
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
};
const HEADERS = {
  // The page shows names and chat typed by strangers. It never treats them as markup, and this is the second lock.
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
  Connection: 'close',
};

const CODE_TTL_MS = 5 * 60_000;
const CODE_TRIES = 5;
/** No 0/O or 1/I: the code is also typed by hand. 32 letters, so a byte maps onto them evenly. */
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Close code that tells the page to ask for a new code instead of reconnecting. */
const NOT_SIGNED_IN = 4401;
const MAX_BUFFERED_BYTES = 4_000_000;
/** Settings can be long lists. Nothing a page has to say is longer than that. */
const MAX_MESSAGE_BYTES = 256 * 1024;

export type DashboardEvent = ProxyEvent | { type: 'log'; level: string; message: string };
type Entry = DashboardEvent & { time: number };

/** The tab an event belongs to, and how many of its kind a newly opened page still gets. */
const KEPT = { chat: 500, log: 500, other: 200 };

/** What the page can see and change of the plugins. */
export interface DashboardPlugins {
  list(): Array<Record<string, unknown>>;
  setEnabled(id: string, enabled: boolean): void;
  changeSettings(id: string, change: Record<string, unknown>): void;
  reload(id: string): Promise<void>;
  /** Input from the plugin's own tab. */
  tabAction(id: string, data: unknown): void;
  /** Where a file of the plugin's tab is, or null. */
  tabFile(id: string, name: string): string | null;
}

/** Plugins of others, to install from the page. */
export interface DashboardStore {
  list(): Promise<object[]>;
  install(id: string, version: unknown): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface DashboardDeps {
  /** The folder with index.html. */
  dir: string;
  /** Holds the keys that browsers sign in with. Outlives a restart, so nobody has to sign in again. */
  keyFile: string;
  /** Icon names by the character Proxal writes for them. */
  icons(): Record<string, string>;
}

/**
 * The web page with chat, logs, events and the plugins, for browsers anywhere on the network.
 *
 * It has no port of its own: ProxyCore passes web requests on from the Minecraft
 * port, which is the one address the player is known to reach.
 *
 * Signing in takes a code that only the player sees, in-game. The browser gets a
 * lasting key in exchange, so the code is worthless once it was used.
 *
 * Everybody hosts Proxal for themselves, so a browser that is signed in sees and
 * changes everything, whichever of their accounts is playing.
 */
export class Dashboard {
  private wss = new WebSocketServer({ noServer: true, path: '/stream', maxPayload: MAX_MESSAGE_BYTES, verifyClient: sameOrigin });
  private signedIn = new Set<WebSocket>();
  private keys: string[];
  private code: { value: string; expires: number; tries: number } | null = null;
  private history: Record<keyof typeof KEPT, Entry[]> = { chat: [], log: [], other: [] };
  private server: string | null = null;
  private signIn: { uri: string; code: string } | null = null;
  /** What the tab of each plugin shows. */
  private tabs = new Map<string, unknown>();
  /** Set once there are any. */
  plugins: DashboardPlugins | null = null;
  store: DashboardStore | null = null;
  private listed = '';
  private listing: NodeJS.Immediate | null = null;

  constructor(private deps: DashboardDeps, signInMs = 5000) {
    this.keys = this.readKeys();

    this.wss.on('connection', (ws) => {
      ws.on('error', () => ws.terminate());
      const deadline = setTimeout(() => ws.close(NOT_SIGNED_IN), signInMs);
      ws.once('close', () => { clearTimeout(deadline); this.signedIn.delete(ws); });
      // The key comes as the first message: an address ends up in the logs of whatever is in between.
      ws.once('message', (data) => {
        clearTimeout(deadline);
        const { key, code } = parse(data.toString());
        if (ws.readyState !== WebSocket.OPEN) return;
        if (!this.knows(key) && !this.redeem(code)) {
          ws.close(NOT_SIGNED_IN);
          return;
        }
        ws.send(JSON.stringify({
          type: 'hello', version: VERSION, key: this.key(), icons: deps.icons(), ...this.state(),
          history: Object.values(this.history).flat(),
          plugins: this.plugins?.list() ?? [], tabs: Object.fromEntries(this.tabs),
        }));
        this.signedIn.add(ws);
        ws.on('message', request => void this.answer(ws, parse(request.toString())));
      });
    });
  }

  /** Answers a web request that was for nobody else. */
  readonly serve = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const url = req.url!.split('?')[0]!;
    const [, id, name] = /^\/plugins\/([a-z0-9-]+)\/(tab\.(?:js|css))$/.exec(url) ?? [];
    const file = id ? this.plugins?.tabFile(id, name!) : Object.hasOwn(FILES, url) ? path.join(this.deps.dir, FILES[url]!) : null;
    if (!file) {
      res.writeHead(404, { Connection: 'close' }).end();
      return;
    }
    fs.readFile(file, (err, body) => {
      if (err) res.writeHead(404, { Connection: 'close' }).end();
      else res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(file)]!, 'Content-Length': body.length }).end(body);
    });
  };

  /** Takes over the WebSocket connections of a server whose requests go to `serve`. */
  attach(web: http.Server): void {
    web.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      this.wss.handleUpgrade(req, socket, head, ws => this.wss.emit('connection', ws, req));
    });
  }

  /** A code that signs one browser in. Replaces the one before. */
  issueCode(): string {
    const letters = [...crypto.randomBytes(8)].map(byte => CODE_LETTERS[byte % 32]).join('');
    this.code = { value: letters, expires: Date.now() + CODE_TTL_MS, tries: 0 };
    return `${letters.slice(0, 4)}-${letters.slice(4)}`;
  }

  /** Signs every browser out. */
  signOut(): void {
    this.code = null;
    this.keys = [];
    this.saveKeys();
    for (const ws of this.signedIn) ws.close(NOT_SIGNED_IN);
    // Closing takes as long as the page likes, and until then it could go on asking.
    this.signedIn.clear();
  }

  /** What the tab of a plugin shows from now on, or null for nothing. May be called as often as one likes. */
  showTab(id: string, data: unknown): void {
    if (JSON.stringify(data) === JSON.stringify(this.tabs.get(id) ?? null)) return;
    if (data === null) this.tabs.delete(id);
    else this.tabs.set(id, data);
    this.send({ type: 'tab', id, data });
  }

  /** Sends the list of plugins once things have settled, if it reads differently by then. */
  pluginsChanged(): void {
    this.listing ??= setImmediate(() => {
      this.listing = null;
      if (this.signedIn.size === 0) return;
      const plugins = this.plugins?.list() ?? [];
      const icons = this.deps.icons();
      const json = JSON.stringify([plugins, icons]);
      if (json === this.listed) return;
      this.listed = json;
      this.send({ type: 'plugins', plugins, icons });
    });
  }

  /** Does what a page asks for, and says how it went. */
  private async answer(ws: WebSocket, request: Record<string, unknown>): Promise<void> {
    const { plugins, store } = this;
    const { n, id, values } = request;
    if (!plugins || !store || typeof id !== 'string' || !this.signedIn.has(ws)) return;
    let error: string | null = null;
    try {
      switch (request['do']) {
        case 'switch': plugins.setEnabled(id, request['on'] === true); break;
        case 'settings': plugins.changeSettings(id, Object(values) as Record<string, unknown>); break;
        case 'reload': await plugins.reload(id); break;
        case 'tab': plugins.tabAction(id, values); break;
        case 'store': ws.send(JSON.stringify({ type: 'store', plugins: await store.list() })); break;
        case 'install': await store.install(id, values); break;
        case 'remove': await store.remove(id); break;
        default: throw new Error('This Proxal does not know how to do that. Reload the page.');
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'done', n, error }));
  }

  push(event: DashboardEvent): void {
    // Whatever a plugin puts on the stream, in any size and number.
    if (event.type === 'packet') return;
    if (this.track(event)) this.send({ type: 'state', ...this.state() });
    // Only ever shown while it is needed, so an old code is not in the history.
    if (event.type === 'authRequired') return;

    const entry: Entry = { ...event, time: Date.now() };
    const kind = event.type in KEPT ? event.type as keyof typeof KEPT : 'other';
    const kept = this.history[kind];
    kept.push(entry);
    if (kept.length > KEPT[kind]) kept.shift();
    this.send(entry);
  }

  private state(): Record<string, unknown> {
    return { server: this.server, signIn: this.signIn };
  }

  /** Follows what the page shows of the connection. True if any of it changed. */
  private track(event: DashboardEvent): boolean {
    switch (event.type) {
      case 'connecting':
        this.server = event.server;
        this.signIn = null;
        return true;
      case 'disconnect':
        this.server = null;
        this.signIn = null;
        return true;
      case 'authRequired':
        this.signIn = { uri: event.verificationUri, code: event.userCode };
        return true;
      case 'authComplete':
        this.signIn = null;
        return true;
      default:
        return false;
    }
  }

  private send(message: object): void {
    let json: string | undefined;
    for (const ws of this.signedIn) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      // A page that stopped reading, such as a sleeping laptop, would fill up memory.
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
      else ws.send(json ??= JSON.stringify(message));
    }
  }

  private knows(given: unknown): boolean {
    if (typeof given !== 'string') return false;
    const buffer = Buffer.from(given);
    return this.keys.some(key => buffer.length === key.length && crypto.timingSafeEqual(buffer, Buffer.from(key)));
  }

  private redeem(given: unknown): boolean {
    if (typeof given !== 'string' || !given || !this.code) return false;
    const { value, expires } = this.code;
    const right = given.toUpperCase().replace(/[^A-Z0-9]/g, '') === value;
    if (right || ++this.code.tries >= CODE_TRIES) this.code = null;
    return right && Date.now() < expires;
  }

  /** What a browser keeps to sign in with again. */
  private key(): string {
    if (this.keys.length === 0) {
      this.keys.push(crypto.randomBytes(32).toString('hex'));
      this.saveKeys();
    }
    return this.keys[0]!;
  }

  /** A broken file only means signing in again. */
  private readKeys(): string[] {
    try {
      // An object with one key for each account, before they all counted the same.
      const saved = Object.values(JSON.parse(fs.readFileSync(this.deps.keyFile, 'utf8')) as object);
      return saved.filter((key): key is string => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key));
    } catch {
      return [];
    }
  }

  private saveKeys(): void {
    fs.mkdirSync(path.dirname(this.deps.keyFile), { recursive: true });
    fs.rmSync(this.deps.keyFile, { force: true });
    fs.writeFileSync(this.deps.keyFile, JSON.stringify(this.keys), { mode: 0o600 });
  }
}

/** What a browser says. Anything that is not an object says nothing. */
function parse(message: string): Record<string, unknown> {
  try {
    return Object(JSON.parse(message));
  } catch {
    return {};
  }
}

/** Keeps other websites from guessing codes through the browser of somebody at home. */
function sameOrigin({ origin, req }: { origin?: string; req: http.IncomingMessage }): boolean {
  return !origin || origin.replace(/^https?:\/\//, '') === req.headers.host;
}
