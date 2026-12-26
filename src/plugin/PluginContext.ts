import type * as http from 'http';
import * as path from 'path';
import type { Database } from 'better-sqlite3';
import { toLegacyText } from '../core/ChatText';
import type { ChatComponent } from '../core/MenuUi';
import type { RawPacket } from '../core/PacketBus';
import type { TabName } from '../core/TabNames';
import * as sdk from '../sdk';
import type { PacketDirection, PacketEvent } from '../types/events';
import type { CommandAnswer, PluginApi, PluginBase, Stop } from './api';
import type { Permission } from './Manifest';
import type { Entry, PluginManager } from './PluginManager';
import type { Settings } from './Schema';

/** Behind every plugin that might block the line, and where the event stream listens as well. */
const CHAT_EVENT_PRIORITY = 100;
/** Behind the segments of the plugins that name their place. */
const ACTIONBAR_PRIORITY = 200;
/** Only the core raises these. */
const CORE_EVENTS = new Set([
  'join', 'disconnect', 'serverChange', 'chat', 'configChange', 'blockUpdate',
  'connect', 'serverSwitch', 'connecting', 'pluginReload', 'authRequired', 'authComplete', 'packet', 'log',
]);

type Data = Record<string, unknown>;

function need(entry: Entry, permission: Permission): void {
  if (!entry.manifest!.permissions.includes(permission)) throw new Error(`the manifest does not ask for the permission ${permission}`);
}

/** Adds values that are looked up anew each time they are read. */
function live<T>(methods: object, values: Record<string, () => unknown>): T {
  for (const [name, get] of Object.entries(values)) Object.defineProperty(methods, name, { get, enumerable: true });
  return methods as T;
}

/** The part of the API that is there while the plugin is switched on. */
export class LoadedBase implements PluginBase {
  readonly manifest;
  readonly config: PluginBase['config'];
  readonly logger: PluginBase['logger'];
  readonly util = sdk;
  readonly dashboard: PluginBase['dashboard'];
  readonly web: PluginBase['web'];
  /** What to do with input from the plugin's tab. */
  action: ((data: unknown) => void) | null = null;
  provider: Parameters<PluginBase['glyphs']>[0] | null = null;
  private open = true;
  private dbOpen = true;
  private database: Database | null = null;

  constructor(private manager: PluginManager, private entry: Entry) {
    const { host } = manager;
    this.manifest = Object.freeze(entry.manifest!);
    this.config = {
      values: manager.settingsOf(entry),
      save: () => { if (this.open) manager.saveSettings(entry); },
    };
    const say = (level: 'debug' | 'info' | 'warn' | 'error') => (message: string): void => host.log[level](`[${entry.id}] ${message}`);
    this.logger = { debug: say('debug'), info: say('info'), warn: say('warn'), error: say('error') };
    this.dashboard = {
      show: (data) => { if (this.open) host.showTab(entry.id, data); },
      onAction: (handler) => { this.action = handler; },
    };
    this.web = {
      on: (address, answer) => {
        need(entry, 'web');
        if (!this.open) return;
        host.web.add(entry.id, address, (req: http.IncomingMessage, res: http.ServerResponse) => {
          manager.run(entry, `its answer to ${address}`, () => answer(req, res));
          // Whoever asked would otherwise wait for an answer that never comes.
          if (!res.writableEnded && entry.errors.at(-1)?.where === `its answer to ${address}`) res.destroy();
        });
      },
    };
  }

  get dataDir(): string {
    return this.manager.host.configManager.getPluginDataDir(this.entry.id);
  }

  get db(): Database {
    if (!this.dbOpen) throw new Error('the plugin is switched off');
    const Sqlite = require('better-sqlite3') as new (file: string) => Database;
    return this.database ??= new Sqlite(path.join(this.dataDir, 'data.db'));
  }

  glyphs(provider: Parameters<PluginBase['glyphs']>[0]): void {
    if (this.open) this.provider = provider;
  }

  switchOff(reason?: string): void {
    if (this.open) this.manager.stopFromInside(this.entry, reason);
  }

  close(): void {
    this.open = false;
    this.action = null;
    this.provider = null;
    this.manager.host.web.remove(this.entry.id);
    this.manager.host.showTab(this.entry.id, null);
  }

  /** Apart from the rest, because onUnload may still be writing. */
  closeDb(): void {
    this.dbOpen = false;
    this.database?.close();
    this.database = null;
  }
}

/**
 * The API of one activation. Everything it hands out is undone when that ends,
 * and after that none of it does anything: an answer from the web that comes too
 * late finds nothing left to send through, even if the plugin is back on by then.
 */
export class ActiveApi implements PluginApi {
  service: object | null = null;
  readonly menuEntries: Array<Parameters<PluginApi['ui']['menuEntry']>[0]> = [];
  private phase: 'active' | 'quiet' | 'closed' = 'active';
  private undo = new Set<Stop>();
  private answers = new Map<string, CommandAnswer>();

  constructor(private manager: PluginManager, private entry: Entry, private base: LoadedBase) {}

  /** No more events, and nothing more to the server. The client may still be tidied up. */
  quiet(): void {
    this.phase = 'quiet';
  }

  close(): void {
    this.phase = 'closed';
    const { host } = this.manager;
    // First, because undoing the rest has other plugins look for it.
    this.service = null;
    for (const stop of this.undo) stop();
    this.undo.clear();
    this.answers.clear();
    this.menuEntries.length = 0;
    host.actionbar.remove(`plugin:${this.entry.id}`);
    host.proxy.dropCommandsOf(this.entry.id);
  }

  /** How many things are registered. */
  get held(): number {
    return this.undo.size + this.answers.size + this.menuEntries.length;
  }

  /** False when the plugin does not take the command. */
  answer(name: string, args: string[]): unknown {
    const answer = this.answers.get(name);
    if (!answer || this.phase !== 'active') return false;
    const failed = (err: unknown): never => {
      const shown = name.startsWith('/') ? name : `/proxal ${name}`;
      this.manager.host.menu.say(`§c${shown} failed: §7${err instanceof Error ? err.message : String(err)}`);
      throw err;
    };
    return this.manager.run(this.entry, `the command ${name}`, () => {
      try {
        const result = answer(args);
        return result instanceof Promise ? result.catch(failed) : result;
      } catch (err) {
        return failed(err);
      }
    }, { typed: true });
  }

  /** Remembers how to undo something. What is asked for too late is undone on the spot. */
  private hold(stop: Stop): Stop {
    if (this.phase !== 'active') {
      stop();
      return () => {};
    }
    const once = (): void => { if (this.undo.delete(once)) stop(); };
    this.undo.add(once);
    return once;
  }

  /** Runs what the plugin wants done by the core, if it is still time for that. */
  private act<T>(allowed: Array<ActiveApi['phase']>, code: () => T): T | undefined {
    return allowed.includes(this.phase) ? this.manager.asCore(code) : undefined;
  }

  get manifest() { return this.base.manifest; }
  get config() { return this.base.config; }
  get logger() { return this.base.logger; }
  get util() { return this.base.util; }
  get dashboard() { return this.base.dashboard; }
  get web() { return this.base.web; }
  get db() { return this.base.db; }
  get dataDir() { return this.base.dataDir; }
  glyphs(provider: Parameters<PluginBase['glyphs']>[0]): void { this.base.glyphs(provider); }
  switchOff(reason?: string): void { if (this.phase === 'active') this.base.switchOff(reason); }

  readonly packets: PluginApi['packets'] = {
    on: (direction, name, handler, priority = 0) => {
      need(this.entry, 'packets:read');
      const { bus } = this.manager.host;
      const mayModify = this.entry.manifest!.permissions.includes('packets:modify');
      // What the player types is what a plugin may answer with a command.
      const typed = direction === 'c2s' && (name === 'chat' || name === 'chat_message' || name === 'chat_command');
      const wrapped = (event: PacketEvent): void | Promise<void> => {
        if (this.phase !== 'active') return undefined;
        return this.manager.handle(this.entry, `its handler for ${name}`, () => handler(mayModify ? event : watched(event)), typed);
      };
      bus.on(direction, name, wrapped, priority, { owner: this.entry.id, readOnly: !mayModify });
      return this.hold(() => bus.off(direction, name, wrapped));
    },
    onRaw: (direction, handler, priority = 0) => {
      need(this.entry, 'packets:raw');
      const { bus } = this.manager.host;
      const wrapped = (packet: RawPacket): void => {
        if (this.phase === 'active') this.manager.run(this.entry, 'its raw packet handler', () => handler(packet));
      };
      bus.onRaw(direction, wrapped, priority, this.entry.id);
      return this.hold(() => bus.offRaw(direction, wrapped));
    },
  };

  readonly client = live<PluginApi['client']>({
    send: (name: string, data: Data): void => {
      need(this.entry, 'client:send');
      this.act(['active', 'quiet'], () => this.manager.host.proxy.deliverToClient(name, data));
    },
    sendRaw: (packet: Buffer): void => {
      need(this.entry, 'packets:raw');
      need(this.entry, 'client:send');
      this.act(['active', 'quiet'], () => this.manager.host.proxy.sendRaw('client', packet));
    },
  }, {
    username: () => this.manager.host.proxy.getUsername() ?? this.manager.host.config.auth.username,
    address: () => this.manager.host.proxy.getClientEndpoint(),
  });

  readonly server = live<PluginApi['server']>({
    send: (name: string, data: Data): void => {
      if (name === 'chat' && typeof data['message'] === 'string') {
        this.server.command(data['message']);
        return;
      }
      need(this.entry, 'server:send');
      this.act(['active'], () => this.manager.host.proxy.sendToServer(name, data));
    },
    sendRaw: (packet: Buffer): void => {
      need(this.entry, 'packets:raw');
      need(this.entry, 'server:send');
      this.act(['active'], () => this.manager.host.proxy.sendRaw('server', packet));
    },
    command: (text: string, { typed = false } = {}): boolean => {
      const { permissions } = this.entry.manifest!;
      if (!permissions.includes('server:auto-commands')) {
        need(this.entry, 'server:commands');
        if (!this.manager.isTyped) throw new Error('without the permission server:auto-commands it may only send a command when the player types one');
      }
      if (this.phase !== 'active') return false;
      if (!this.manager.mayCommand(this.entry)) {
        this.logger.debug(`may not send commands here, so this one was dropped: ${text}`);
        return false;
      }
      this.act(['active'], () => this.manager.host.proxy.sendToServer('chat', { message: text }, typed ? 'user' : 'auto', this.entry.id));
      return true;
    },
  }, {
    name: () => this.manager.environment?.server ?? '',
    host: () => this.manager.environment?.host ?? '',
    version: () => this.manager.environment?.version ?? '',
    joined: () => this.manager.isJoined,
  });

  readonly events: PluginApi['events'] = {
    on: (type: string, handler: (event: never) => void): Stop => {
      if (type !== 'chat') return this.hold(this.manager.listen(this.entry, type, handler));
      const { bus } = this.manager.host;
      const stops = (['s2c', 'c2s'] as const).map((direction: PacketDirection) => {
        const forward = ({ data }: PacketEvent): void => {
          const { message, position } = data as { message?: unknown; position?: number };
          if (typeof message !== 'string' || this.phase !== 'active') return;
          // Only the server sends JSON; what the player typed is already text.
          const event = { direction, message: direction === 's2c' ? toLegacyText(message) : message, position };
          this.manager.run(this.entry, 'its chat handler', () => handler(event as never), { typed: direction === 'c2s' });
        };
        bus.on(direction, 'chat', forward, CHAT_EVENT_PRIORITY, { owner: this.entry.id, readOnly: true });
        return () => bus.off(direction, 'chat', forward);
      });
      return this.hold(() => stops.forEach(stop => stop()));
    },
    emit: (type, data) => {
      if (CORE_EVENTS.has(type)) throw new Error(`only Proxal itself raises the event ${type}`);
      this.act(['active'], () => {
        this.manager.tell(type, data);
        this.manager.host.publish(type, data);
      });
    },
  };

  get state(): PluginApi['state'] {
    return Object.freeze({ ...this.manager.host.tracker.state, available: this.manager.host.tracker.is18 });
  }

  getBlock(x: number, y: number, z: number): { id: number; meta: number } | null {
    return this.manager.host.tracker.getBlock(x, y, z);
  }

  sidebar(): string[] {
    return this.manager.host.tracker.getSidebarLines();
  }

  readonly players: PluginApi['players'] = {
    uuid: name => Promise.resolve(this.players.inTab(name)?.uuid.replace(/-/g, '') ?? this.manager.asCore(() => this.manager.host.mojang.uuid(name))),
    inTab: (name) => {
      const wanted = name.toLowerCase();
      for (const entry of this.manager.host.tracker.state.tabList.values()) if (entry.name.toLowerCase() === wanted) return entry;
      return undefined;
    },
  };

  readonly commands: PluginApi['commands'] = {
    on: (name, answer) => {
      if (!this.entry.manifest!.commands.some(command => command.name === name)) throw new Error(`the manifest has no command ${name}`);
      if (this.phase === 'active') this.answers.set(name, answer);
    },
    run: (text) => {
      if (!this.manager.isTyped) throw new Error('commands.run is only for answering what the player typed');
      if (text === '/proxal' || text.startsWith('/proxal ')) this.act(['active'], () => this.manager.host.menu.run(text));
      else this.server.command(text, { typed: true });
    },
  };

  readonly timers: PluginApi['timers'] = {
    every: (ms, run) => {
      const timer = setInterval(() => this.manager.run(this.entry, 'its timer', run), ms);
      timer.unref();
      return this.hold(() => clearInterval(timer));
    },
    after: (ms, run) => {
      const timer = setTimeout(() => {
        stop();
        this.manager.run(this.entry, 'its timer', run);
      }, ms);
      timer.unref();
      const stop = this.hold(() => clearTimeout(timer));
      return stop;
    },
  };

  readonly tasks: PluginApi['tasks'] = {
    run: (work) => {
      const controller = new AbortController();
      const stop = this.hold(() => controller.abort());
      if (controller.signal.aborted) return;
      this.manager.run(this.entry, 'its background task', async () => {
        try {
          await work(controller.signal);
        } catch (err) {
          if (!controller.signal.aborted) throw err;
        } finally {
          stop();
        }
      });
    },
  };

  readonly ui = live<PluginApi['ui']>({
    chat: (text: string | string[]): void => {
      for (const line of [text].flat()) this.client.send('chat', { message: JSON.stringify({ text: line }), position: 0 });
    },
    components: (components: ChatComponent[]): void => {
      this.client.send('chat', { message: JSON.stringify(components), position: 0 });
    },
    menu: (components: ChatComponent[]): void => {
      need(this.entry, 'client:send');
      this.act(['active'], () => this.manager.host.menu.show(components));
    },
    menuEntry: (entry: ActiveApi['menuEntries'][number]): void => {
      if (this.phase === 'active') this.menuEntries.push(entry);
    },
    title: (title: string, subtitle = ''): void => {
      this.client.send('title', { action: 0, text: JSON.stringify({ text: title }) });
      this.client.send('title', { action: 1, text: JSON.stringify({ text: subtitle }) });
    },
    sound: (soundName: string, volume = 1, pitch = 1): void => {
      if (!this.manager.host.tracker.is18) return;
      const { x, y, z } = this.manager.host.tracker.state.player;
      this.client.send('named_sound_effect', { soundName, x: x * 8, y: y * 8, z: z * 8, volume, pitch: Math.round(pitch * 63) });
    },
    actionbar: (render: () => string | null, priority = ACTIONBAR_PRIORITY): void => {
      need(this.entry, 'client:send');
      this.act(['active'], () => this.manager.host.actionbar.add({
        name: `plugin:${this.entry.id}`, priority, render: () => this.manager.run(this.entry, 'its action bar', render) ?? null,
      }));
    },
    tabNames: (render: (username: string) => TabName | null, priority = 0): void => {
      need(this.entry, 'client:send');
      if (this.phase !== 'active' || !this.manager.host.tracker.is18) return;
      const { tabNames } = this.manager.host;
      tabNames.add({ owner: this.entry.id, priority, render: name => this.manager.run(this.entry, 'its tab names', () => render(name)) ?? null });
      this.hold(() => tabNames.remove(this.entry.id));
    },
    refreshTab: (username?: string): boolean => this.act(['active', 'quiet'], () => this.manager.host.tabNames.refresh(username)) ?? false,
    glyph: (name: string): string | null => this.manager.glyph(name),
  }, {
    prefix: () => `${this.manager.host.config.chat.color}${this.manager.host.config.chat.prefix}`,
    menuOpen: () => this.manager.host.menu.isOpen(),
  });

  readonly services: PluginApi['services'] = {
    provide: (service) => { if (this.phase === 'active') this.service = service; },
    get: <S>(id: string): S | null => {
      const { dependencies, optionalDependencies } = this.entry.manifest!;
      if (![...dependencies, ...optionalDependencies].includes(id)) throw new Error(`the manifest does not name ${id} as a dependency`);
      return this.phase === 'closed' ? null : this.manager.service(id) as S | null;
    },
  };
}

/** The event for a plugin that may only look. */
function watched(event: PacketEvent): PacketEvent {
  return {
    direction: event.direction, name: event.name, data: Object.freeze({ ...event.data }) as Settings, cancelled: false, canModify: false,
    cancel: () => { throw new Error('the manifest does not ask for the permission packets:modify'); },
  };
}
