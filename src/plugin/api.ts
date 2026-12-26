/**
 * What a plugin gets to work with. All of it is types: a plugin imports nothing
 * from Proxal that has to be there when it runs, so it can live in any folder.
 */
import type { Database } from 'better-sqlite3';
import type * as http from 'http';
import type * as sdk from '../sdk';
import type { BlockUpdate } from '../core/GameStateTracker';
import type { TabName } from '../core/TabNames';
import type { PacketDirection, PacketEvent } from '../types/events';
import type { GameState } from '../types/state';
import type { RawPacket } from '../core/PacketBus';
import type { PluginManifest } from './Manifest';
import type { Settings } from './Schema';

export type { BlockUpdate, GameState, PacketDirection, PacketEvent, RawPacket, TabName };

/** Ends what the call that returned it began. Happens by itself when the plugin is switched off. */
export type Stop = () => void;
type Data = Record<string, unknown>;
type ChatComponent = sdk.ChatComponent;

/**
 * The default export of a plugin's index file is a class like this, made without
 * arguments. Everything is optional.
 *
 * onLoad and onUnload go with the switch in the dashboard. onEnable and onDisable
 * go with a connection on which the plugin may run, so they come in between, any
 * number of times.
 */
export interface Plugin<T = Settings> {
  onLoad?(base: PluginBase<T>): void | Promise<void>;
  /** Register everything before the first `await`, or the first packets go by unseen. */
  onEnable?(api: PluginApi<T>): void | Promise<void>;
  /** Handlers have stopped, and nothing more can go to the server. Undo here what the client still shows. */
  onDisable?(): void;
  onUnload?(): void | Promise<void>;
}

/** What there is for as long as the plugin is switched on, also while nobody plays. */
export interface PluginBase<T = Settings> {
  readonly manifest: Readonly<PluginManifest>;
  readonly config: {
    /** With the defaults of the schema filled in. Change it as you like, then save. */
    readonly values: T;
    save(): void;
  };
  readonly logger: Record<'debug' | 'info' | 'warn' | 'error', (message: string) => void>;
  /** An SQLite database of its own. Opened when it is first used. */
  readonly db: Database;
  /** A folder of its own. */
  readonly dataDir: string;
  readonly util: typeof sdk;
  readonly dashboard: {
    /** What the plugin's tab shows from now on. Any JSON. */
    show(data: unknown): void;
    /** Called with what the tab sends. */
    onAction(handler: (data: unknown) => void): void;
  };
  readonly web: {
    /** Answers requests for one address on the Minecraft port. Needs `web`. */
    on(path: string, answer: http.RequestListener): void;
  };
  /** Supplies the icons that `ui.glyph` finds: by name, and all of them by their character. */
  glyphs(provider: { get(name: string): string | null; all(): Record<string, string> }): void;
  /** Switches the plugin off, as in the dashboard. A reason is shown there. */
  switchOff(reason?: string): void;
}

export interface PluginEvents {
  /** The server has let the player in. */
  join: { server: string; host: string };
  /** The player has left Proxal. The plugin is disabled right after. */
  disconnect: { reason: string };
  /** Another connection is about to open: to another server, or to the same one again. */
  serverChange: { from: string; to: string; host: string };
  /** §-coded text, on every version. What a plugin blocked does not show up here. */
  chat: { direction: PacketDirection; message: string; position?: number };
  /** Somebody changed the settings in the dashboard. */
  configChange: Record<string, never>;
  blockUpdate: BlockUpdate;
}

/** `false`, right away and not as a promise, leaves the command to the server. */
export type CommandAnswer = (args: string[]) => unknown;

/**
 * What there is while the plugin may run: on a server and a version it is meant
 * for. Each time it is a new one, and the old one does nothing any more, so what
 * finishes too late cannot send anything.
 */
export interface PluginApi<T = Settings> extends PluginBase<T> {
  readonly packets: {
    /**
     * Sees each packet of that name, or all with '*'. Lower priority comes first, and
     * at the same one the smaller plugin id. Changing `event.data` or calling
     * `event.cancel()` needs `packets:modify`; a cancelled packet reaches no later
     * plugin. A promise holds up everything behind the packet, for a second at most.
     *
     * Names and fields are those of the player's version, with one exception: chat is
     * `chat` with `message` and `position` on all of them, also where the protocol has
     * other packets for it. What another player signed can only be read there, and
     * `event.canModify` is false.
     */
    on(direction: PacketDirection, name: string, handler: (event: PacketEvent) => void | Promise<void>, priority?: number): Stop;
    /** The packet's bytes, before anybody else sees it. Needs `packets:raw`. */
    onRaw(direction: PacketDirection, handler: (packet: RawPacket) => void, priority?: number): Stop;
  };
  readonly client: {
    readonly username: string;
    /** `host:port` at which the client reaches Proxal. */
    readonly address: string | null;
    /**
     * Throws when the packet does not fit the protocol, which is that of the player's
     * version. `chat`, `title` and `resource_pack_send` may have the fields of 1.8 on all of them.
     */
    send(name: string, data: Data): void;
    /** Packet id and fields, without the length. Needs `packets:raw` as well. */
    sendRaw(packet: Buffer): void;
  };
  readonly server: {
    readonly name: string;
    readonly host: string;
    /** The Minecraft version. */
    readonly version: string;
    /** Whether the player is in already. A plugin that was just switched on has missed the start then. */
    readonly joined: boolean;
    send(name: string, data: Data): void;
    sendRaw(packet: Buffer): void;
    /**
     * Says something in chat, usually a command. Goes through Proxal's pacing, which
     * drops repeats unless the player typed them. False when the plugin may not send
     * commands on this server. Needs `server:auto-commands`, or `server:commands`
     * in answer to what the player typed.
     */
    command(text: string, options?: { typed?: boolean }): boolean;
  };
  readonly events: {
    on<K extends keyof PluginEvents>(type: K, handler: (event: PluginEvents[K]) => void): Stop;
    on(type: string, handler: (event: Data) => void): Stop;
    /** For other plugins, the event stream and the dashboard. The core's own names are taken. */
    emit(type: string, data: Data): void;
  };
  /**
   * What the server has told the client so far. Proxal only follows this on 1.8: on
   * other versions `available` is false, and everything but the tab list stays empty.
   */
  readonly state: Readonly<GameState & { available: boolean }>;
  getBlock(x: number, y: number, z: number): { id: number; meta: number } | null;
  /** The sidebar as it reads on screen, top line first. */
  sidebar(): string[];
  readonly players: {
    /** Without dashes. From the tab list, else from Mojang. Null when no account has the name. */
    uuid(name: string): Promise<string | null>;
    /** The tab list's entry, by name in any case. */
    inTab(name: string): { uuid: string; name: string } | undefined;
  };
  readonly commands: {
    /** Answers a command of the manifest. `/proxal x` is 'x' there, and `/x` is '/x'. */
    on(name: string, answer: CommandAnswer): void;
    /** Does what the player typing it would do. Aliases are not looked up again. */
    run(text: string): void;
  };
  readonly timers: {
    every(ms: number, run: () => void): Stop;
    after(ms: number, run: () => void): Stop;
  };
  readonly tasks: {
    /** Work in the background. The signal ends with the plugin; what fails after that is no error. */
    run(work: (signal: AbortSignal) => Promise<void>): void;
  };
  readonly ui: {
    /** What Proxal puts in front of its own chat lines, with its colour. */
    readonly prefix: string;
    /** One chat line, or one for each. */
    chat(text: string | string[]): void;
    /** One line with something to click. */
    components(components: ChatComponent[]): void;
    /** A menu screen: server chat waits until it is closed. */
    menu(components: ChatComponent[]): void;
    readonly menuOpen: boolean;
    /** A row in the menu of `/proxal`. Lower order is further up. */
    menuEntry(entry: { label: string; summary(): string; command: string; icon?: string; order?: number }): void;
    title(title: string, subtitle?: string): void;
    /** Only on 1.8, whose names it takes. */
    sound(name: string, volume?: number, pitch?: number): void;
    /** A piece of the action bar. Asked once a second. Lower priority is further left. */
    actionbar(render: () => string | null, priority?: number): void;
    /** Changes names in the tab list, on 1.8 only. Everyone's changes are put together, and undone by themselves. */
    tabNames(render: (username: string) => TabName | null, priority?: number): void;
    /** Asks for the names again. False when the tab list has no such player. */
    refreshTab(username?: string): boolean;
    /** The character that draws an icon, or null without one. Nothing for the server or other players to see. */
    glyph(name: string): string | null;
  };
  readonly services: {
    /** What other plugins get when they ask for this one. */
    provide(service: object): void;
    /** What a plugin named in the dependencies provides. Null while it is not active, so ask each time. */
    get<S>(id: string): S | null;
  };
}
