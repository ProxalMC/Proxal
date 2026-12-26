import { AsyncLocalStorage } from 'async_hooks';
import * as fs from 'fs';
import * as path from 'path';
import type { ConfigManager } from '../config/ConfigManager';
import type { ActionbarHub } from '../core/Actionbar';
import type { GameStateTracker } from '../core/GameStateTracker';
import type { ChatComponent } from '../core/MenuUi';
import type { Mojang } from '../core/Mojang';
import type { PacketBus } from '../core/PacketBus';
import type { Environment, ProxyCore } from '../core/ProxyCore';
import type { TabNames } from '../core/TabNames';
import type { WebRoutes } from '../core/WebRoutes';
import type { PluginState, ProxalConfig } from '../types/config';
import type { Plugin } from './api';
import { ManifestCommand, matchesServer, matchesVersion, parseManifest, PERMISSIONS, PluginManifest } from './Manifest';
import { ActiveApi, LoadedBase } from './PluginContext';
import { checkValue, getSetting, parseSchema, setSetting, SettingField, Settings, withDefaults } from './Schema';

/** This many errors within the window, and the plugin goes off. */
const MAX_ERRORS = 5;
const ERROR_WINDOW_MS = 60_000;
/** Longer than this no packet waits for a plugin. */
const LIMIT_MS = 1000;
const KEPT_ERRORS = 10;
const NOBODY = 'nobody is playing';

/** What the core lends to plugins. */
export interface PluginHost {
  bus: PacketBus;
  proxy: Pick<ProxyCore, 'deliverToClient' | 'sendToServer' | 'sendRaw' | 'dropCommandsOf' | 'getEnvironment' | 'getUsername' | 'getClientEndpoint'>;
  tracker: GameStateTracker;
  mojang: Mojang;
  actionbar: ActionbarHub;
  tabNames: TabNames;
  web: WebRoutes;
  config: ProxalConfig;
  configManager: ConfigManager;
  log: Record<'debug' | 'info' | 'warn' | 'error', (message: string) => void>;
  menu: { show(components: ChatComponent[]): void; isOpen(): boolean; run(text: string): void; say(text: string): void };
  /** Puts an event of a plugin on the event stream. */
  publish(type: string, data: Record<string, unknown>): void;
  /** Hands data to the dashboard tab of a plugin. */
  showTab(id: string, data: unknown): void;
  /** Told when the list for the dashboard reads differently. */
  changed(): void;
  /** Names `/proxal` keeps to itself. */
  reserved: ReadonlySet<string>;
}

export interface Entry {
  id: string;
  /** The folder. */
  dir: string;
  bundled: boolean;
  /** Null while the manifest is not valid. */
  manifest: PluginManifest | null;
  schema: SettingField[];
  /** Why it can never run the way it is, or null. */
  problem: string | null;
  /** Which dependency it cannot have, or null. */
  unmet: string | null;
  /** Why the last attempt to start it failed. Tried again with the next connection. */
  startError: string | null;
  loading: boolean;
  loaded: { instance: Plugin; base: LoadedBase } | null;
  active: ActiveApi | null;
  /** Why it is not active although it is on. */
  waiting: string | null;
  errors: Array<{ time: number; where: string; message: string }>;
  /** Made once and then kept: the plugin holds on to this very object. */
  settings: Settings | null;
  /** What the file has where an environment variable is in force. */
  underEnv: Map<string, unknown>;
}

/** What `migrate.ts` makes of a config from before the features were plugins. `readConfig` reads `config/<name>.json`. */
export type Migration = (old: Record<string, unknown>, readConfig: (name: string) => Record<string, unknown>) => (PluginState & { settings?: Settings }) | null;

export interface FoundCommand {
  plugin: string;
  label: string;
  command: ManifestCommand;
  enabled: boolean;
  /** Why the plugin does not answer now, or null. */
  obstacle: string | null;
  run(args: string[]): unknown;
}

const brokenBy = (entry: Entry): string | null => entry.problem ?? entry.unmet;
const byId = (a: Entry, b: Entry): number => (a.id < b.id ? -1 : 1);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Finds the plugins, decides when each may run, and keeps what goes wrong in them away from everything else. */
export class PluginManager {
  private entries = new Map<string, Entry>();
  /** Dependencies first. */
  private order: Entry[] = [];
  private env: Environment | null = null;
  isJoined = false;
  /** Whose code is running, through every timer and promise that comes of it. */
  private scope = new AsyncLocalStorage<{ entry: Entry; typed: boolean } | undefined>();
  private listeners: Array<{ type: string; entry: Entry; handler: (event: never) => void }> = [];
  private evaluating = false;
  private watcher: import('chokidar').FSWatcher | null = null;
  private reloading: Promise<unknown> = Promise.resolve();

  private folders: Array<{ path: string; bundled: boolean }>;

  /** A folder may be missing. With the same plugin in two of them, the first has it. */
  constructor(readonly host: PluginHost, folders: Array<{ path: string; bundled: boolean }>) {
    // A checkout keeps its own plugins where the bundled ones are.
    this.folders = folders.filter((folder, i) => folders.findIndex(other => other.path === folder.path) === i);
  }

  /* ---------------------------------------------------------------- finding */

  start(): void {
    this.scan();
    for (const entry of this.order) if (this.stateOf(entry.id).enabled) this.load(entry);
    this.evaluate();
  }

  async stop(): Promise<void> {
    await this.watcher?.close();
    for (const entry of [...this.order].reverse()) await this.unload(entry);
  }

  private scan(): void {
    this.entries.clear();
    for (const { path: folder, bundled } of this.folders) {
      const found = fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : [];
      for (const file of found) {
        if (/^[_.]/.test(file.name)) continue;
        // Follows links, so that a plugin can be worked on in a folder of its own.
        if (fs.statSync(path.join(folder, file.name), { throwIfNoEntry: false })?.isDirectory()) this.add(path.join(folder, file.name), bundled);
        else if (!bundled && file.name.endsWith('.js')) this.addBroken(path.join(folder, file.name), 'plugins are folders with a manifest.json now, single files are no longer loaded');
      }
    }
    this.link();
    this.adopt();
  }

  private add(dir: string, bundled: boolean): Entry | null {
    const entry = this.read(dir, bundled);
    const first = this.entries.get(entry.id);
    if (first) {
      // The sources of a bundled plugin, next to the build of the same.
      if (codeOf(dir)) this.addBroken(dir, `there already is a ${first.bundled ? 'bundled ' : ''}plugin with the id ${entry.id}`);
      return null;
    }
    this.entries.set(entry.id, entry);
    return entry;
  }

  private addBroken(file: string, problem: string): void {
    this.entries.set(file, { ...blank(file, file, false), problem });
  }

  /** Reads what a plugin says about itself. None of its code runs here. */
  private read(dir: string, bundled: boolean): Entry {
    const entry = blank(path.basename(dir), dir, bundled);
    try {
      const file = path.join(dir, 'manifest.json');
      if (!fs.existsSync(file)) throw new Error('manifest.json is missing');
      entry.manifest = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')), entry.id);
      if (!codeOf(dir)) throw new Error('index.js is missing');
      if (entry.manifest.tab && !fs.existsSync(path.join(dir, 'dashboard', 'tab.js'))) throw new Error('it has a tab, but no dashboard/tab.js');
      const schema = path.join(dir, 'config.schema.json');
      if (fs.existsSync(schema)) entry.schema = parseSchema(JSON.parse(fs.readFileSync(schema, 'utf8')));
    } catch (err) {
      entry.problem = messageOf(err);
      this.host.log.error(`Plugin ${entry.id} cannot be loaded: ${entry.problem}`);
    }
    return entry;
  }

  /** Puts dependencies first, and finds the ones that cannot be met. */
  private link(): void {
    const order: Entry[] = [];
    const visiting = new Set<Entry>();
    const visit = (entry: Entry): void => {
      if (order.includes(entry) || visiting.has(entry)) return;
      visiting.add(entry);
      for (const id of [...entry.manifest?.dependencies ?? [], ...entry.manifest?.optionalDependencies ?? []]) {
        const other = this.entries.get(id);
        if (other) visit(other);
      }
      order.push(entry);
    };
    [...this.entries.values()].sort(byId).forEach(visit);
    this.order = order;
    for (const entry of order) {
      entry.unmet = null;
      for (const id of entry.manifest?.dependencies ?? []) {
        if (!this.entries.get(id)?.manifest) entry.unmet = `it needs the plugin ${id}, which is not there`;
        else if (this.dependsOn(id, entry.id)) entry.unmet = `it and ${id} need each other`;
      }
    }
  }

  private dependsOn(id: string, wanted: string, seen = new Set<string>()): boolean {
    if (id === wanted) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return (this.entries.get(id)?.manifest?.dependencies ?? []).some(next => this.dependsOn(next, wanted, seen));
  }

  /** Notes down every plugin seen for the first time: off, or as it was before it became one. */
  private adopt(): void {
    const { config, configManager, log } = this.host;
    let added = false;
    for (const entry of this.order) {
      if (!entry.manifest || Object.hasOwn(config.plugins, entry.id)) continue;
      let state: PluginState = { enabled: false };
      const file = ['js', 'ts'].map(ext => path.join(entry.dir, `migrate.${ext}`)).find(fs.existsSync);
      if (entry.bundled && file && configManager.old) {
        try {
          const { settings, ...rest } = (require(file) as { default: Migration }).default(structuredClone(configManager.old), name => configManager.loadPluginConfig(name)) ?? { enabled: false };
          if (settings && !fs.existsSync(configManager.getPluginConfigPath(entry.id))) configManager.savePluginConfig(entry.id, settings);
          state = rest;
        } catch (err) {
          log.error(`The settings of ${entry.id} could not be taken over: ${messageOf(err)}`);
          entry.problem = `its old settings could not be taken over: ${messageOf(err)}`;
          continue; // Not noted down, so the next start tries again.
        }
      }
      config.plugins[entry.id] = state;
      added = true;
    }
    if (added) configManager.save(config);
  }

  private stateOf(id: string): PluginState {
    return this.host.config.plugins[id] ?? { enabled: false };
  }

  private setState(id: string, change: Partial<PluginState>): void {
    this.host.config.plugins[id] = { ...this.stateOf(id), ...change };
    this.host.configManager.save(this.host.config);
  }

  /* ------------------------------------------------------------ running code */

  /**
   * Runs code of a plugin. An error is noted against the plugin and goes no
   * further. A promise is cut off after `limitMs`, for whoever has to wait for it.
   */
  run<T>(entry: Entry, where: string, code: () => T, { typed = false, limitMs = 0 } = {}): T | undefined {
    return this.scope.run({ entry, typed }, () => {
      try {
        const result = code();
        if (!(result instanceof Promise)) return result;
        const safe = result.catch((err: unknown) => this.fail(entry, where, err));
        if (!limitMs) return safe as T;
        let timer: NodeJS.Timeout;
        const limit = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.fail(entry, where, new Error(`took longer than ${limitMs} ms, so nothing waits for it any more`));
            resolve();
          }, limitMs);
        });
        return Promise.race([safe, limit]).finally(() => clearTimeout(timer)) as T;
      } catch (err) {
        this.fail(entry, where, err);
        return undefined;
      }
    });
  }

  /** For packets, which may not wait forever. */
  handle(entry: Entry, where: string, code: () => void | Promise<void>, typed: boolean): void | Promise<void> {
    return this.run(entry, where, code, { typed, limitMs: LIMIT_MS });
  }

  /** Runs code of the core that a plugin called, so that what goes wrong in there later is not put down to the plugin. */
  asCore<T>(code: () => T): T {
    return this.scope.run(undefined, code);
  }

  /** Whether the running code is an answer to what the player typed. */
  get isTyped(): boolean {
    return this.scope.getStore()?.typed ?? false;
  }

  /** Takes an error nobody caught. False when it does not come from a plugin. */
  blame(err: unknown): boolean {
    const running = this.scope.getStore();
    if (!running) return false;
    this.fail(running.entry, 'background work', err);
    return true;
  }

  private fail(entry: Entry, where: string, err: unknown): void {
    this.host.log.error(`[${entry.id}] ${where} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    entry.errors.push({ time: Date.now(), where, message: messageOf(err) });
    if (entry.errors.length > KEPT_ERRORS) entry.errors.shift();
    const recent = entry.errors.filter(error => error.time > Date.now() - ERROR_WINDOW_MS);
    if (recent.length >= MAX_ERRORS && this.stateOf(entry.id).enabled) {
      this.asCore(() => this.switchOff(entry.id, `${MAX_ERRORS} errors within a minute, the last one in ${where}: ${messageOf(err)}`));
    }
    this.host.changed();
  }

  /* --------------------------------------------------------------- lifecycle */

  private load(entry: Entry): void {
    if (entry.loaded || brokenBy(entry)) return;
    entry.startError = null;
    let started = false;
    this.run(entry, 'loading', () => {
      const exported = require(codeOf(entry.dir)!) as { default?: new () => Plugin };
      if (typeof exported.default !== 'function') throw new Error('the index file has no class as its default export');
      const base = new LoadedBase(this, entry);
      entry.loaded = { instance: new exported.default(), base };
      const ready = entry.loaded.instance.onLoad?.(base);
      started = true;
      if (!(ready instanceof Promise)) return undefined;
      entry.loading = true;
      return ready.then(() => {
        entry.loading = false;
        this.asCore(() => this.evaluate());
      }, (err) => {
        entry.loading = false;
        this.dropLoaded(entry, messageOf(err));
        this.asCore(() => this.evaluate());
        throw err;
      });
    });
    if (!started) this.dropLoaded(entry, entry.errors.at(-1)?.message ?? 'it did not load');
  }

  private dropLoaded(entry: Entry, reason: string): void {
    entry.loaded?.base.close();
    entry.loaded?.base.closeDb();
    entry.loaded = null;
    entry.startError = `it failed to load: ${reason}`;
  }

  private async unload(entry: Entry): Promise<void> {
    this.deactivate(entry);
    const loaded = entry.loaded;
    if (!loaded) return;
    entry.loaded = null;
    const done = this.run(entry, 'onUnload', () => loaded.instance.onUnload?.(), { limitMs: LIMIT_MS });
    // Not after the wait: by then the plugin may be on again, with the same addresses.
    loaded.base.close();
    await done;
    loaded.base.closeDb();
  }

  private activate(entry: Entry): void {
    const api = new ActiveApi(this, entry, entry.loaded!.base);
    entry.active = api;
    let started = false;
    this.run(entry, 'onEnable', () => {
      const result = entry.loaded!.instance.onEnable?.(api);
      started = true;
      return result;
    });
    if (started) return;
    entry.startError = `it failed to start: ${entry.errors.at(-1)?.message}`;
    entry.waiting = entry.startError;
    this.deactivate(entry);
  }

  private deactivate(entry: Entry): void {
    const api = entry.active;
    if (!api) return;
    api.quiet();
    this.run(entry, 'onDisable', () => entry.loaded?.instance.onDisable?.());
    api.close();
    entry.active = null;
  }

  /** Why a plugin may not run right now, or null. `active` are the ones that may. */
  private obstacleTo(entry: Entry, active: Set<string>): string | null {
    const { manifest } = entry;
    if (brokenBy(entry) || !manifest) return brokenBy(entry) ?? 'its manifest is not valid';
    if (!this.stateOf(entry.id).enabled) return 'it is switched off';
    if (entry.startError) return entry.startError;
    if (entry.loading || !entry.loaded) return 'it is still loading';
    if (!this.env) return NOBODY;
    if (!matchesServer(manifest.servers, this.env.host)) return `it only runs on ${manifest.servers.join(', ')}`;
    if (!matchesVersion(manifest.minecraftVersions, this.env.version)) {
      return `it only runs on Minecraft ${manifest.minecraftVersions.join(', ')}, and this is ${this.env.version}`;
    }
    const missing = manifest.dependencies.find(id => !active.has(id));
    return missing ? `it needs ${missing}, which is not active` : null;
  }

  /** Starts and stops plugins until exactly those run that may. */
  private evaluate(): void {
    // Stopping one can bring this about again, and the pass after sees to that.
    if (this.evaluating) return;
    this.evaluating = true;
    try {
      for (let pass = 0; pass < 10; pass++) {
        const active = new Set<string>();
        for (const entry of this.order) {
          entry.waiting = this.obstacleTo(entry, active);
          if (!entry.waiting) active.add(entry.id);
        }
        const stop = [...this.order].reverse().filter(entry => entry.active && entry.waiting);
        const start = this.order.filter(entry => !entry.active && !entry.waiting);
        if (stop.length + start.length === 0) break;
        stop.forEach(entry => this.deactivate(entry));
        for (const entry of start) if (this.obstacleTo(entry, active) === null) this.activate(entry);
      }
    } finally {
      this.evaluating = false;
    }
    this.host.changed();
  }

  /* -------------------------------------------------------------- what happens */

  /** A connection is about to open. Nothing has been sent on it yet. */
  connectionOpens(): void {
    const from = this.env?.server ?? '';
    const stay = this.order.filter(entry => entry.active).map(entry => ({ entry, api: entry.active }));
    this.env = this.host.proxy.getEnvironment();
    this.isJoined = false;
    this.host.tabNames.forget();
    for (const entry of this.order) {
      if (!entry.startError) continue;
      entry.startError = null;
      if (this.stateOf(entry.id).enabled) this.load(entry);
    }
    this.evaluate();
    if (!this.env) return;
    const event = { from, to: this.env.server, host: this.env.host };
    for (const { entry, api } of stay) if (entry.active === api) this.tell('serverChange', event, entry);
  }

  /** The server has let the player in. Some send that packet again later on. */
  joined(): void {
    if (!this.env || this.isJoined) return;
    this.isJoined = true;
    this.tell('join', { server: this.env.server, host: this.env.host });
  }

  playerLeft(reason: string): void {
    this.tell('disconnect', { reason });
    this.env = null;
    this.evaluate();
  }

  listen(entry: Entry, type: string, handler: (event: never) => void): () => void {
    const listener = { type, entry, handler };
    this.listeners.push(listener);
    this.listeners.sort((a, b) => byId(a.entry, b.entry));
    return () => { this.listeners = this.listeners.filter(other => other !== listener); };
  }

  /** Raises an event for every plugin that listens, or for one. */
  tell(type: string, event: object, only?: Entry): void {
    for (const { type: wanted, entry, handler } of [...this.listeners]) {
      if (wanted === type && entry.active && (!only || only === entry)) this.run(entry, `its ${type} handler`, () => handler(event as never));
    }
  }

  /* ------------------------------------------------------------ for the player */

  get environment(): Environment | null {
    return this.env;
  }

  /** Whether a plugin may send commands to the server the player is on. */
  mayCommand(entry: Entry): boolean {
    const { servers, commandServers } = entry.manifest!;
    return this.env !== null && matchesServer(commandServers ?? servers, this.env.host);
  }

  /** What an active plugin offers to others, or null. */
  service(id: string): object | null {
    return this.entries.get(id)?.active?.service ?? null;
  }

  private known(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`There is no plugin ${id}`);
    return entry;
  }

  setEnabled(id: string, enabled: boolean): void {
    if (!enabled) {
      this.switchOff(id, null);
      return;
    }
    const entry = this.known(id);
    if (brokenBy(entry)) throw new Error(`${entry.manifest?.name ?? id} cannot be switched on: ${brokenBy(entry)}`);
    this.setState(id, { enabled: true, stoppedBecause: undefined });
    entry.errors = [];
    this.load(entry);
    this.evaluate();
  }

  private switchOff(id: string, reason: string | null): void {
    const entry = this.known(id);
    this.setState(id, { enabled: false, stoppedBecause: reason ?? undefined });
    if (reason) this.host.log.warn(`Plugin ${id} was switched off: ${reason}`);
    entry.startError = null;
    this.evaluate();
    void this.unload(entry);
  }

  stopFromInside(entry: Entry, reason?: string): void {
    this.asCore(() => this.switchOff(entry.id, reason ?? null));
  }

  /** One at a time: a file saved twice in a row must not end up loaded twice. */
  reload(id: string): Promise<void> {
    return this.inTurn(async () => {
      const old = this.entries.get(id);
      const folder = this.folders.find(({ path: folderPath }) => (old ? path.dirname(old.dir) === folderPath : fs.existsSync(path.join(folderPath, id))));
      if (!folder || !/^[^/\\]+$/.test(id)) throw new Error(`There is no plugin ${id}`);
      const dir = path.join(folder.path, id);
      if (old) {
        await this.unload(old);
        this.entries.delete(id);
      }
      forgetCode(dir);
      const entry = fs.existsSync(dir) ? this.add(dir, folder.bundled) : null;
      this.link();
      this.adopt();
      if (entry && this.stateOf(id).enabled) this.load(entry);
      this.evaluate();
      this.host.publish('pluginReload', { pluginName: id });
      const problem = entry && (brokenBy(entry) ?? entry.startError);
      if (problem) throw new Error(problem);
    });
  }

  /** Also finds plugins that are new, and forgets those that are gone. */
  reloadAll(): Promise<void> {
    return this.inTurn(async () => {
      for (const entry of [...this.order].reverse()) {
        await this.unload(entry);
        forgetCode(entry.dir);
      }
      this.scan();
      for (const entry of this.order) if (this.stateOf(entry.id).enabled) this.load(entry);
      this.evaluate();
      const failed = this.order.filter(entry => brokenBy(entry) ?? entry.startError);
      if (failed.length > 0) throw new Error(failed.map(entry => `${entry.id}: ${brokenBy(entry) ?? entry.startError}`).join('; '));
    });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.reloading.then(work);
    this.reloading = run.catch(() => undefined);
    return run;
  }

  /** Reloads a plugin when one of its files changes. */
  watch(): void {
    const chokidar = require('chokidar') as typeof import('chokidar');
    const watched = this.folders.filter(folder => !folder.bundled || process.env.NODE_ENV === 'development').map(folder => folder.path);
    const due = new Map<string, NodeJS.Timeout>();
    this.watcher = chokidar.watch(watched, {
      ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 300 }, ignored: /node_modules|\.test\.ts$/,
    });
    this.watcher.on('all', (_event, file) => {
      const id = watched.map(folder => path.relative(folder, file)).find(relative => !relative.startsWith('..'))?.split(path.sep)[0];
      if (!id || /^[_.]/.test(id) || /\.\w+$/.test(id)) return;
      clearTimeout(due.get(id));
      due.set(id, setTimeout(() => {
        this.host.log.info(`Reloading the plugin ${id}`);
        void this.reload(id).catch((err: Error) => this.host.log.error(`Reloading ${id}: ${err.message}`));
      }, 100));
    });
  }

  /* ---------------------------------------------------------------- commands */

  /**
   * Who answers a command, by what is typed after `/proxal `, or with its slash for
   * one of its own. With two of the same name it is the one that is on, and then
   * the smaller id. The other one goes by `id:name`.
   */
  findCommand(typed: string): FoundCommand | null {
    const [, id, short] = /^([^/:]+):(.+)$/.exec(typed) ?? [];
    const names = id ? [short!, `/${short!}`] : [typed];
    const found = this.order
      .filter(entry => entry.manifest && !brokenBy(entry) && (!id || entry.id === id))
      .flatMap(entry => entry.manifest!.commands.filter(c => [c.name, ...c.aliases].some(n => names.includes(n))).map(command => ({ entry, command })))
      .sort((a, b) => Number(this.stateOf(b.entry.id).enabled) - Number(this.stateOf(a.entry.id).enabled) || byId(a.entry, b.entry))[0];
    if (!found) return null;
    const { entry, command } = found;
    return {
      plugin: entry.id,
      label: entry.manifest!.name,
      command,
      enabled: this.stateOf(entry.id).enabled,
      obstacle: entry.active ? null : entry.waiting,
      run: args => (entry.active ? entry.active.answer(command.name, args) : false),
    };
  }

  /** The commands of all plugins that are on, for help and tab completion. */
  commands(): ManifestCommand[] {
    return this.order.filter(entry => entry.manifest && !brokenBy(entry) && this.stateOf(entry.id).enabled).sort(byId).flatMap(entry => entry.manifest!.commands);
  }

  menuEntries(): Array<{ label: string; summary: string; command: string; icon?: string }> {
    return this.order.flatMap(entry => (entry.active?.menuEntries ?? []).map(row => ({ entry, row })))
      .sort((a, b) => (a.row.order ?? 100) - (b.row.order ?? 100) || byId(a.entry, b.entry))
      .map(({ entry, row }) => ({ ...row, summary: this.run(entry, 'its menu entry', () => row.summary()) ?? '' }));
  }

  glyph(name: string): string | null {
    for (const entry of this.order) {
      const provider = entry.loaded?.base.provider;
      const glyph = provider && this.run(entry, 'its icons', () => provider.get(name));
      if (glyph) return glyph;
    }
    return null;
  }

  /** Every icon there is, by the character that stands for it. */
  allGlyphs(): Record<string, string> {
    return Object.assign({}, ...this.order.map(({ loaded }, i) => loaded?.base.provider && this.run(this.order[i]!, 'its icons', () => loaded.base.provider!.all())));
  }

  /* ---------------------------------------------------------------- settings */

  settingsOf(entry: Entry): Settings {
    if (entry.settings) return entry.settings;
    const values = withDefaults(entry.schema, this.host.configManager.loadPluginConfig(entry.id));
    for (const field of entry.schema) {
      const given = field.env && process.env[field.env];
      if (!given) continue;
      entry.underEnv.set(field.key, getSetting(values, field.key));
      setSetting(values, field.key, given);
    }
    return entry.settings = values;
  }

  /** What an environment variable supplies never ends up in the file. */
  saveSettings(entry: Entry): void {
    const values = this.settingsOf(entry);
    for (const field of entry.schema) {
      if (!entry.underEnv.has(field.key)) continue;
      const value = getSetting(values, field.key);
      if (value !== process.env[field.env!]) entry.underEnv.set(field.key, value);
      setSetting(values, field.key, process.env[field.env!]);
    }
    const saved = structuredClone(values);
    for (const [key, value] of entry.underEnv) setSetting(saved, key, value);
    this.host.configManager.savePluginConfig(entry.id, saved);
    this.host.changed();
  }

  /** Settings from the dashboard, by key. All of them or none. */
  changeSettings(id: string, change: Record<string, unknown>): void {
    const entry = this.known(id);
    const checked = Object.entries(change).map(([key, value]) => {
      const field = entry.schema.find(f => f.key === key);
      if (!field) throw new Error(`There is no setting ${key}`);
      if (entry.underEnv.has(key)) throw new Error(`${field.label} is set by ${field.env}`);
      try {
        return [key, checkValue(field, value)] as const;
      } catch (err) {
        throw new Error(`${field.label} ${messageOf(err)}`, { cause: err });
      }
    });
    const values = this.settingsOf(entry);
    for (const [key, value] of checked) setSetting(values, key, value);
    this.saveSettings(entry);
    this.tell('configChange', {}, entry);
  }

  /** What a plugin's tab in the dashboard sends. */
  tabAction(id: string, data: unknown): void {
    const entry = this.known(id);
    if (entry.loaded?.base.action) this.run(entry, 'its dashboard tab', () => entry.loaded!.base.action!(data));
  }

  /** A file of the dashboard tab of a plugin that is on. */
  tabFile(id: string, name: string): string | null {
    const entry = this.entries.get(id);
    return entry?.loaded && entry.manifest?.tab ? path.join(entry.dir, 'dashboard', name) : null;
  }

  /** How much of a plugin is left in the core. Nothing, once it is off. */
  tracesOf(id: string): number {
    return this.host.bus.countOf(id) + this.listeners.filter(listener => listener.entry.id === id).length + (this.entries.get(id)?.active?.held ?? 0);
  }

  /** Everything the dashboard shows. A secret is only ever told to be set. */
  list(): Array<Record<string, unknown>> {
    return [...this.entries.values()].sort(byId).map((entry) => {
      const { manifest } = entry;
      const { enabled, stoppedBecause } = this.stateOf(entry.id);
      const status = brokenBy(entry) ? 'broken' : !enabled ? 'off' : entry.active ? 'active' : entry.startError ? 'broken' : 'waiting';
      const about = {
        id: entry.id, name: manifest?.name ?? path.basename(entry.id), bundled: entry.bundled, enabled, status,
        reason: status === 'off' ? stoppedBecause ?? null : status === 'active' ? null : entry.waiting,
        errors: entry.errors,
      };
      if (!manifest || brokenBy(entry)) return about;
      const values = this.settingsOf(entry);
      return {
        ...about,
        description: manifest.description, version: manifest.version, author: manifest.author,
        servers: manifest.servers, commandServers: manifest.commandServers ?? manifest.servers,
        minecraftVersions: manifest.minecraftVersions,
        dependencies: manifest.dependencies,
        permissions: manifest.permissions.map(permission => PERMISSIONS[permission]),
        sendsCommands: manifest.permissions.some(permission => permission === 'server:commands' || permission === 'server:auto-commands'),
        commands: manifest.commands.map(({ name, aliases, description }) => ({ name, aliases, description })),
        conflicts: enabled ? this.conflictsOf(entry) : [],
        // With a stamp, so that a page fetches the tab again after a change.
        tab: entry.loaded && manifest.tab ? { title: manifest.tab, stamp: fs.statSync(path.join(entry.dir, 'dashboard', 'tab.js')).mtimeMs } : null,
        settings: entry.schema.map(field => ({
          ...field,
          fromEnv: entry.underEnv.has(field.key) ? field.env : undefined,
          value: field.type === 'secret' ? Boolean(getSetting(values, field.key)) : getSetting(values, field.key),
        })),
      };
    });
  }

  private conflictsOf(entry: Entry): string[] {
    return entry.manifest!.commands.flatMap(command => [command.name, ...command.aliases]).flatMap((name) => {
      const shown = name.startsWith('/') ? name : `/proxal ${name}`;
      const owner = this.host.reserved.has(name) ? 'Proxal itself' : this.findCommand(name)?.plugin;
      return owner === entry.id ? [] : [`${shown} belongs to ${owner}. This one goes by /proxal ${entry.id}:${name.replace('/', '')}`];
    });
  }
}

function blank(id: string, dir: string, bundled: boolean): Entry {
  return {
    id, dir, bundled, manifest: null, schema: [], problem: null, unmet: null, startError: null, loading: false,
    loaded: null, active: null, waiting: null, errors: [], settings: null, underEnv: new Map(),
  };
}

/** The file to start with. TypeScript only where Proxal itself runs from its sources. */
function codeOf(dir: string): string | null {
  const names = process.env.NODE_ENV === 'production' ? ['index.js'] : ['index.js', 'index.ts'];
  return names.map(name => path.join(dir, name)).find(fs.existsSync) ?? null;
}

function forgetCode(dir: string): void {
  const inside = [dir, fs.existsSync(dir) ? fs.realpathSync(dir) : dir].map(folder => folder + path.sep);
  for (const file of Object.keys(require.cache)) if (inside.some(folder => file.startsWith(folder))) delete require.cache[file];
}
