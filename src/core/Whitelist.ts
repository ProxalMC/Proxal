import type { ConfigManager } from '../config/ConfigManager';
import type { ProxalConfig } from '../types/config';
import type { Logger } from '../utils/Logger';
import { uuidKey } from './GameStateTracker';
import type { Mojang } from './Mojang';
import { SAFE_USERNAME } from './ProxyCore';

export interface WhitelistEntry {
  /** As of their last login. */
  name: string;
  /** The account. Missing until the first login in online mode if they were added in offline mode, which knows only names. */
  uuid?: string;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Who may join. As long as it is empty, whoever joins first is put on it. */
export class Whitelist {
  private entries: WhitelistEntry[];
  /** Whether somebody was just put on it by joining, and has yet to be told. */
  claimed = false;

  constructor(
    private config: ProxalConfig,
    private configManager: Pick<ConfigManager, 'loadWhitelist' | 'saveWhitelist'>,
    private mojang: Pick<Mojang, 'uuid'>,
    private log: Pick<Logger, 'info' | 'error'>,
  ) {
    this.entries = configManager.loadWhitelist();
  }

  names(): string[] {
    return this.entries.map(entry => entry.name);
  }

  /** Whether a player who just logged in may stay. In offline mode the uuid is made up from the name, and ignored. */
  admit(name: string, uuid: string): boolean {
    const player: WhitelistEntry = this.config.auth.offline ? { name } : { name, uuid: uuidKey(uuid) };
    if (this.entries.length === 0) {
      this.claimed = true;
      this.log.info(`${name} is the first to join, and now on the whitelist`);
      this.keep([player]);
      return true;
    }
    const known = this.find(player);
    if (!known) return false;
    if (player.uuid && (known.uuid !== player.uuid || known.name !== name)) {
      this.keep(this.entries.map(entry => (entry === known ? player : entry)));
    }
    return true;
  }

  async add(name: string): Promise<void> {
    if (!SAFE_USERNAME.test(name)) throw new Error(`${name} is not a Minecraft name`);
    const player: WhitelistEntry = { name };
    if (!this.config.auth.offline) {
      const uuid = await this.mojang.uuid(name);
      if (!uuid) throw new Error(`No account is called ${name}`);
      player.uuid = uuidKey(uuid);
    }
    if (this.find(player)) throw new Error(`${name} is already on the whitelist`);
    this.save([...this.entries, player]);
  }

  /** `playing` is who asks. They stay on it, so it can never become empty and open to the next one. */
  remove(name: string, playing: string | null): void {
    if (playing && same(name, playing)) throw new Error('You cannot remove yourself');
    const rest = this.entries.filter(entry => !same(entry.name, name));
    if (rest.length === this.entries.length) throw new Error(`${name} is not on the whitelist`);
    this.save(rest);
  }

  /** A name changes hands, so once an account is known only that counts. */
  private find({ name, uuid }: WhitelistEntry): WhitelistEntry | undefined {
    return this.entries.find(entry => entry.uuid !== undefined && uuidKey(entry.uuid) === uuid)
      ?? this.entries.find(entry => (uuid === undefined || entry.uuid === undefined) && same(entry.name, name));
  }

  private save(entries: WhitelistEntry[]): void {
    this.configManager.saveWhitelist(entries);
    this.entries = entries;
  }

  /** For a login, which a full disk must not get in the way of. */
  private keep(entries: WhitelistEntry[]): void {
    this.entries = entries;
    try {
      this.configManager.saveWhitelist(entries);
    } catch (err) {
      this.log.error(`The whitelist could not be saved: ${(err as Error).message}`);
    }
  }
}
