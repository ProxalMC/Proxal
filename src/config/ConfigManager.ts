import * as fs from 'fs';
import * as path from 'path';
import { ProxalConfig, DEFAULT_CONFIG } from '../types/config';
import type { WhitelistEntry } from '../core/Whitelist';
import { DATA_DIR } from '../constants';

export class ConfigManager {
  private proxalDir: string;
  private configPath: string;
  /** What each command-line override replaced, so save() can put it back. */
  private overridden: Array<{ get(c: ProxalConfig): unknown; set(c: ProxalConfig, v: unknown): void; from: unknown; to: unknown }> = [];

  /** The config as it was found, for plugins to take their settings from. Null when Proxal starts here for the first time. */
  old: Record<string, unknown> | null = null;

  constructor(proxalDir: string = DATA_DIR) {
    this.proxalDir = proxalDir;
    this.configPath = path.join(proxalDir, 'config.json');
  }

  load(): ProxalConfig {
    const saved = this.readJson(this.configPath);
    // The default of 0.1.0, which every saved config holds. Nobody chose it.
    if (saved['motd'] === '§6Proxal §7Proxy') delete saved['motd'];
    // Nobody has to have changed a setting, but everybody has signed in.
    const isNew = !fs.existsSync(this.configPath) && !fs.existsSync(path.join(this.proxalDir, 'auth_cache'));
    this.old = isNew ? null : structuredClone(saved);
    return this.deepMerge(structuredClone(DEFAULT_CONFIG), saved);
  }

  /** Applies command-line flags to the running config without them ever being saved. */
  applyOverrides(config: ProxalConfig, flags: { port?: number; offline?: boolean; unsafeMode?: boolean }): void {
    const override = <T>(value: T | undefined, get: (c: ProxalConfig) => T, set: (c: ProxalConfig, v: T) => void): void => {
      if (value === undefined) return;
      this.overridden.push({ get, set: set as (c: ProxalConfig, v: unknown) => void, from: get(config), to: value });
      set(config, value);
    };
    override(flags.port, c => c.listenPort, (c, v) => { c.listenPort = v; });
    override(flags.offline, c => c.auth.offline, (c, v) => { c.auth.offline = v; });
    override(flags.unsafeMode, c => c.unsafeMode, (c, v) => { c.unsafeMode = v; });
  }

  save(config: ProxalConfig): void {
    const saved = { ...config, auth: { ...config.auth } };
    for (const o of this.overridden) {
      if (o.get(saved) === o.to) o.set(saved, o.from);
    }
    this.writeJson(this.configPath, saved);
  }

  /**
   * An unreadable file is copied aside first: the next save writes over it, and
   * one stray comma must not cost the player their API keys.
   */
  private readJson(file: string): Record<string, unknown> {
    if (!fs.existsSync(file)) return {};
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      const backup = `${file}.broken-${Date.now()}`;
      fs.copyFileSync(file, backup);
      fs.chmodSync(backup, 0o600);
      console.warn(`[Proxal] ${file} could not be read (${(err as Error).message}). Using defaults; your file was kept as ${backup}`);
      return {};
    }
  }

  /** Written beside the target and renamed, so a crash cannot leave half a file. */
  private writeJson(file: string, data: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Follows a symlinked config instead of replacing the link.
    const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
    const tmp = `${target}.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, target);
  }

  /** Apart from config.json, which falls back to defaults: a file that cannot be read must not let everybody in. */
  loadWhitelist(): WhitelistEntry[] {
    const file = this.getWhitelistPath();
    if (!fs.existsSync(file)) return [];
    let list: unknown;
    try {
      list = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`${file} could not be read (${(err as Error).message}). Fix it, or delete it to let the next player who joins start a new one`, { cause: err });
    }
    const valid = Array.isArray(list) && list.every(entry => typeof entry?.name === 'string' && ['string', 'undefined'].includes(typeof entry.uuid));
    if (!valid) throw new Error(`${file} has to be a list like [{ "name": "Steve" }]`);
    return list as WhitelistEntry[];
  }

  saveWhitelist(list: WhitelistEntry[]): void {
    this.writeJson(this.getWhitelistPath(), list);
  }

  private getWhitelistPath(): string {
    return path.join(this.proxalDir, 'whitelist.json');
  }

  loadPluginConfig(name: string): Record<string, unknown> {
    return this.readJson(this.getPluginConfigPath(name));
  }

  savePluginConfig(name: string, data: Record<string, unknown>): void {
    this.writeJson(this.getPluginConfigPath(name), data);
  }

  getPluginConfigPath(name: string): string {
    return path.join(this.proxalDir, 'config', `${name}.json`);
  }

  getPluginDataDir(name: string): string {
    const p = path.join(this.proxalDir, 'data', name);
    fs.mkdirSync(p, { recursive: true });
    return p;
  }

  loadFavicon(faviconPath: string): string | null {
    if (!fs.existsSync(faviconPath)) {
      console.warn(`[Proxal] loadFavicon: file not found: ${faviconPath}`);
      return null;
    }

    let buf: Buffer;
    try {
      buf = fs.readFileSync(faviconPath);
    } catch {
      console.warn(`[Proxal] loadFavicon: failed to read: ${faviconPath}`);
      return null;
    }

    // Validate PNG signature: 8 bytes \x89PNG\r\n\x1a\n
    const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (buf.length < 24 || !buf.slice(0, 8).equals(PNG_SIG)) {
      console.warn(`[Proxal] loadFavicon: not a valid PNG: ${faviconPath}`);
      return null;
    }

    // Read IHDR chunk: bytes 8-11 = length (should be 13), bytes 12-15 = 'IHDR',
    // bytes 16-19 = width, bytes 20-23 = height
    const chunkLen = buf.readUInt32BE(8);
    const chunkType = buf.slice(12, 16).toString('ascii');
    if (chunkLen !== 13 || chunkType !== 'IHDR') {
      console.warn(`[Proxal] loadFavicon: missing IHDR chunk: ${faviconPath}`);
      return null;
    }

    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width !== 64 || height !== 64) {
      console.warn(`[Proxal] loadFavicon: must be 64x64, got ${width}x${height}: ${faviconPath}`);
      return null;
    }

    return 'data:image/png;base64,' + buf.toString('base64');
  }

  private deepMerge<T extends object>(defaults: T, override: Partial<T>): T {
    const result = { ...defaults } as Record<string, unknown>;
    for (const key of Object.keys(defaults) as Array<keyof T>) {
      const defVal = defaults[key];
      const overVal = (override as Record<string, unknown>)[key as string];
      if (overVal === undefined || overVal === null) continue;
      if (
        typeof defVal === 'object' && defVal !== null && !Array.isArray(defVal) &&
        typeof overVal === 'object' && overVal !== null && !Array.isArray(overVal)
      ) {
        result[key as string] = this.deepMerge(defVal as object, overVal as object);
      } else {
        result[key as string] = overVal;
      }
    }
    // Include any extra keys from override not in defaults
    for (const key of Object.keys(override as object)) {
      if (!(key in defaults)) {
        result[key] = (override as Record<string, unknown>)[key];
      }
    }
    return result as T;
  }
}
