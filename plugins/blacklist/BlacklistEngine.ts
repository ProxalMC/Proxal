import type { Packets } from '../_lib/packets';
import { BlacklistConfig, BlacklistEntry } from './types';
import type { ChatComponent } from '../../src/sdk';
import { extractText, mentionsName, parseLobbyChat, parseWhoList } from '../_lib/ChatParser';
import { BlacklistError } from './Http';
import { BlacklistService, partyWorthy } from './BlacklistService';
import { buildAlert, buildPartyMessage, formatBadges } from './Tags';
import type { IconLookup } from '../../src/sdk';

/** One warning per problem per minute; the alternative is a wall of red text. */
const WARN_COOLDOWN_MS = 60_000;

/** An outage outlasts a lobby, so it is reported far less often than a bad key. */
const NETWORK_WARN_COOLDOWN_MS = 5 * 60_000;

/** How long a player stays "already alerted" for. Covers a whole game. */
const ALERT_COOLDOWN_MS = 10 * 60_000;

const WARNINGS: Record<string, string> = {
  'no-key': '§5BL §cNo blacklist API key set. Use §e/proxal bl urchinkey <key>§c or §e/proxal bl seraphkey <key>§c.',
  'bad-key': '§5BL §cA blacklist API key was rejected. Set a new one with §e/proxal bl urchinkey/seraphkey <key>§c.',
  'rate-limited': '§5BL §cBlacklist rate limit hit — checks paused briefly.',
  'network': '§5BL §cCould not reach a blacklist API.',
};

export interface BlacklistEngineDeps {
  getConfig(): BlacklistConfig;
  service: BlacklistService;
  /** Sends lines to the local client, one chat packet per line. */
  sendChat(lines: string[]): void;
  /** Sends a pre-built clickable component list to the local client. */
  sendComponents(components: ChatComponent[]): void;
  /** Sends a command upstream as if the player typed it. */
  sendCommand(command: string): void;
  playSound(name: string): void;
  getSelfName(): string;
  /** `debug` is optional and expected to be a no-op unless debug logging is on. */
  log: { error(message: string): void; debug?(message: string): void };
  /** Asks for the names in the tab list again. */
  refreshTab(username?: string): void;
  /** True while still queued in a BedWars pre-game (waiting) lobby. */
  isWaitingLobby(): boolean;
  /** Optional: without it badges stay as ASCII codes. */
  glyphFor?: IconLookup;
  /**
   * Optional: resolves once anything else triggered by the same chat line has
   * finished printing. Alerts wait on it so they land under the BedWars
   * ranking for that /who instead of racing it into the middle of the roster.
   */
  settleOutput?(): Promise<void>;
}

/**
 * Watches lobby chat for names, asks Urchin and Seraph about them and emits one
 * merged alert per tagged player.
 *
 * It listens on the same `ONLINE:` line the BedWars ranking uses, so a single
 * `/who` feeds both, but it is wired separately: blacklist alerts stay on when
 * BedWars utilities are switched off.
 */
export class BlacklistEngine {
  private deps: BlacklistEngineDeps;
  private running = false;
  private lastWarnAt: Map<string, number> = new Map();
  private alertedAt: Map<string, number> = new Map();
  /** Tagged players already badged. A game outlasts the lookup cache, a badge must not blink out. */
  private badged: Map<string, BlacklistEntry> = new Map();
  private pending: Promise<void> = Promise.resolve();
  private partyQueue: string[] = [];
  private partyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: BlacklistEngineDeps) {
    this.deps = deps;
  }

  subscribe(packets: Packets): void {
    packets.on('s2c', 'chat', (event) => {
      if (!this.running) return;

      const data = event.data as { message?: string; position?: number };
      if (typeof data.message !== 'string') return;
      // Position 2 is the action bar — never chat worth parsing.
      if (data.position === 2) return;

      // Must stay synchronous: awaiting an API call here stalls every packet
      // behind this one. Routing decides synchronously; lookups run detached.
      this.handleLine(extractText(data.message));
    });
  }

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
    this.reset();
  }

  reset(): void {
    this.alertedAt.clear();
    this.badged.clear();
    this.partyQueue = [];
    if (this.partyTimer !== null) {
      clearTimeout(this.partyTimer);
      this.partyTimer = null;
    }
  }

  /**
   * Warms the tag cache for a roster without alerting on it. BedWars awaits
   * this before printing its ranking, so the badges are there to be rendered
   * rather than arriving seconds after the line they belong on.
   *
   * Failures are reported through the normal warning path and swallowed: a
   * blacklist outage must not hold up or cancel the stats output.
   */
  async prefetch(usernames: string[]): Promise<void> {
    if (!this.deps.service.hasAnyKey()) return;
    const started = Date.now();
    try {
      const entries = await this.deps.service.lookupMany(usernames);
      const tagged = [...entries.values()].filter(entry => entry.tags.length > 0);
      // The stats may be on the tab already, and with alerts off nobody else adds the tags.
      for (const entry of tagged) this.pushTab(entry.username);
      this.debug(`prefetch: ${usernames.length} names, ${tagged.length} tagged, ${Date.now() - started}ms`);
    } catch (err) {
      this.debug(`prefetch: failed after ${Date.now() - started}ms`);
      this.warn(err);
    }
  }

  /** Routes one plain-text chat line. Synchronous by design — see subscribe(). */
  handleLine(line: string): void {
    const config = this.deps.getConfig();
    if (!config.alerts.enabled || !this.deps.service.hasAnyKey()) return;

    const names = parseWhoList(line);
    if (names) {
      this.track(this.checkAndAlert(names));
      return;
    }

    const chat = parseLobbyChat(line);
    if (!chat) return;
    if (chat.sender.toLowerCase() === this.deps.getSelfName().toLowerCase()) return;

    // A mention is worth checking wherever it happens; plain lobby chatter is
    // only worth checking while actually queued, not in the main hub.
    const isMention = mentionsName(chat.message, this.deps.getSelfName());
    const isWaitingLobbySpeaker = config.lobbyChat && this.deps.isWaitingLobby();
    if (!isMention && !isWaitingLobbySpeaker) return;
    this.track(this.checkAndAlert([chat.sender]));
  }

  /** Looks names up and prints an alert for each tagged player. */
  async checkAndAlert(usernames: string[]): Promise<void> {
    const config = this.deps.getConfig();
    const started = Date.now();
    let entries: Map<string, BlacklistEntry>;
    try {
      entries = await this.deps.service.lookupMany(usernames);
    } catch (err) {
      this.warn(err);
      return;
    }

    const tagged = [...entries.values()].filter(entry => entry.tags.length > 0);
    this.debug(`lookup: ${usernames.length} names, ${tagged.length} tagged, ${Date.now() - started}ms`);
    if (tagged.length === 0) return;

    // The badge belongs on the tab entry for as long as the player is there,
    // which has nothing to do with whether they are worth alerting about
    // again — tying the two together used to leave a player who was alerted in
    // the last game with no badge at all in this one.
    for (const entry of tagged) this.pushTab(entry.username);

    // Claimed only once a player turns out to be tagged, so a failed or empty
    // lookup does not silence the next /who.
    const fresh = tagged.filter(entry => this.claim(entry.username));
    if (fresh.length === 0) return;

    const emit = () => {
      this.debug(`alert: ${fresh.map(e => e.username).join(', ')} — ${Date.now() - started}ms after the line`);
      for (const entry of fresh) {
        this.deps.sendComponents(buildAlert(entry.username, entry.tags, Date.now(), this.deps.glyphFor));
        this.queueParty(entry);
      }
      if (config.alerts.sound) this.deps.playSound('note.pling');
    };

    // Whatever else the same line set off prints first, so the alerts sit under
    // it; the configured delay is then counted from there. The delay itself is
    // left detached — idle() is about lookups having settled, not about a
    // wall-clock wait having elapsed.
    await this.deps.settleOutput?.();
    if (config.alerts.delayMs <= 0) {
      emit();
      return;
    }
    const timer = setTimeout(() => { if (this.running) emit(); }, config.alerts.delayMs);
    timer.unref?.();
  }

  /** `/proxal bl check <player>` — the on-demand version of an alert. */
  async check(username: string): Promise<void> {
    if (!this.deps.service.hasAnyKey()) {
      this.deps.sendChat(['§5BL §cNo API key set. Use §e/proxal bl urchinkey <key>§c or §e/proxal bl seraphkey <key>§c.']);
      return;
    }
    let entry: BlacklistEntry;
    try {
      entry = await this.deps.service.lookup(username);
    } catch (err) {
      this.warn(err);
      return;
    }
    if (entry.tags.length === 0) {
      this.deps.sendChat([entry.incomplete
        ? `§5BL §7${username} §ccould not be fully checked. Try again in a moment.`
        : `§5BL §7${username} §ais not tagged.`]);
      return;
    }
    this.deps.sendComponents(buildAlert(entry.username, entry.tags, Date.now(), this.deps.glyphFor));
    this.pushTab(entry.username);
  }

  /** `/proxal bl test` — reports on each configured key in turn. */
  async testKeys(urchin: () => Promise<unknown>, seraph: () => Promise<unknown>): Promise<void> {
    const lines: string[] = [];
    for (const [label, run] of [['Urchin', urchin], ['Seraph', seraph]] as const) {
      try {
        await run();
        lines.push(`§5BL §a${label} API key works.`);
      } catch (err) {
        const reason = err instanceof BlacklistError && err.kind === 'no-key'
          ? 'no key set'
          : (err as Error).message;
        lines.push(`§5BL §c${label}: ${reason}`);
      }
    }
    this.deps.sendChat(lines);
  }

  clearCache(): void {
    this.deps.service.clearCache();
    this.alertedAt.clear();
    this.badged.clear();
  }

  /** Resolves once every lookup started so far has settled. */
  async idle(): Promise<void> {
    await this.pending;
  }

  /** Entry point for failures raised inside the service's own parallel jobs. */
  reportError(err: unknown): void {
    this.warn(err);
  }

  /** True the first time a name is seen in the cooldown window. */
  private claim(username: string): boolean {
    const key = username.toLowerCase();
    const last = this.alertedAt.get(key) ?? 0;
    if (Date.now() - last < ALERT_COOLDOWN_MS) return false;
    this.alertedAt.set(key, Date.now());
    return true;
  }

  private pushTab(username: string): void {
    if (this.deps.getConfig().tabTags) this.deps.refreshTab(username);
  }

  private queueParty(entry: BlacklistEntry): void {
    const config = this.deps.getConfig();
    if (!config.partyChat.enabled) return;
    const worthy = partyWorthy(entry.tags);
    if (worthy.length === 0) return;

    this.partyQueue.push(buildPartyMessage(entry.username, worthy));
    if (this.partyTimer === null) this.drainParty();
  }

  /** Hypixel drops messages sent back to back, so they go out on a timer. */
  private drainParty(): void {
    const message = this.partyQueue.shift();
    if (message === undefined) {
      this.partyTimer = null;
      return;
    }
    this.deps.sendCommand(`/pc ${message}`);
    this.partyTimer = setTimeout(() => {
      this.partyTimer = null;
      if (this.running) this.drainParty();
    }, Math.max(0, this.deps.getConfig().partyChat.delayMs));
  }

  /** Queues detached work so a failure cannot reject into the packet pipeline. */
  private track(work: Promise<void>): void {
    this.pending = this.pending.then(() => work).catch(() => undefined);
  }

  private debug(message: string): void {
    this.deps.log.debug?.(message);
  }

  private warn(err: unknown): void {
    if (err instanceof BlacklistError) {
      if (err.kind === 'network') {
        // Per service, so one API being down is named instead of blamed on both.
        const name = err.service === 'seraph' ? 'Seraph' : 'Urchin';
        if (this.warnOnce(`network:${err.service}`, `§5BL §cCould not reach ${name}.`, NETWORK_WARN_COOLDOWN_MS)) {
          this.deps.log.error(`${err.service}: ${err.message}`);
        }
        return;
      }
      this.warnOnce(err.kind, WARNINGS[err.kind] ?? WARNINGS['network']);
      return;
    }
    this.deps.log.error(`${(err as Error).message}`);
    this.warnOnce('network', WARNINGS['network'], NETWORK_WARN_COOLDOWN_MS);
  }

  /** False when the player was told only recently. */
  private warnOnce(kind: string, message: string, cooldownMs = WARN_COOLDOWN_MS): boolean {
    const last = this.lastWarnAt.get(kind) ?? 0;
    if (Date.now() - last < cooldownMs) return false;
    this.lastWarnAt.set(kind, Date.now());
    this.deps.sendChat([message]);
    return true;
  }

  /** Badge run for a player, for callers that render their own line. */
  badgesFor(username: string): string | null {
    const key = username.toLowerCase();
    const entry = this.deps.service.peek(username) ?? this.badged.get(key);
    if (!entry || entry.tags.length === 0) {
      this.badged.delete(key);
      return null;
    }
    this.badged.set(key, entry);
    return formatBadges(entry.tags, this.deps.glyphFor);
  }
}
