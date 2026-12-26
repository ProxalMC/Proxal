import type { IconLookup } from '../../src/sdk';
import { extractText } from '../_lib/ChatParser';
import type { Packets } from '../_lib/packets';
import { parsePartyMessage } from '../_lib/PartyParser';
import { LanyardApi, LanyardError } from './LanyardApi';
import {
  formatAnnouncement, formatIdle, formatPartyReply, formatStopped, formatTrack,
} from './SpotifyFormatter';
import type { SpotifyConfig, SpotifyTrack } from './types';

/** One warning per problem per minute; a dead API must not spam the chat. */
const WARN_COOLDOWN_MS = 60_000;

/** Lanyard is a free service — polling it faster than this is rude. */
const MIN_REFRESH_MS = 5000;

/** Enough that a party cannot turn `!song` into a message gun. */
const PARTY_REPLY_COOLDOWN_MS = 2500;

const WARNINGS: Record<string, string> = {
  'no-user': '§cNo Discord user ID set. Use §e/proxal sp user <id>§c.',
  'not-found': '§cLanyard does not know that Discord account — it has to join §ediscord.gg/lanyard§c first.',
  'rate-limited': '§cLanyard rate limit hit — Spotify paused briefly.',
  'network': '§cCould not reach Lanyard.',
  'unavailable': '§cLanyard is not answering right now.',
};

export interface SpotifyDeps {
  getConfig(): SpotifyConfig;
  api: LanyardApi;
  /** Prints lines in the player's own chat. */
  sendChat(lines: string[]): void;
  /** Sends a command upstream as if the player typed it. */
  sendCommand(command: string): void;
  /** Optional: a pack glyph in front of the track. */
  icon?: IconLookup;
  log: { error(message: string): void };
}

/**
 * Keeps whatever the player's Discord account is listening to on hand: on the
 * action bar behind the BedWars line, optionally announced in chat, and as the
 * answer to `!song` in party chat.
 */
export class SpotifyEngine {
  private deps: SpotifyDeps;
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** What is playing as of the last poll, or null while nothing is. */
  private track: SpotifyTrack | null = null;
  /** The track the chat announcement last named, so it is named only once. */
  private announcedId: string | null = null;
  private lastWarnAt: Map<string, number> = new Map();
  private lastPartyReplyAt = 0;
  /** Every fetch chains onto this, so tests (and `!song`) can wait for one. */
  private pending: Promise<void> = Promise.resolve();

  constructor(deps: SpotifyDeps) {
    this.deps = deps;
  }

  subscribe(packets: Packets): void {
    packets.on('s2c', 'chat', (event) => {
      if (!this.running) return;
      const config = this.deps.getConfig();
      if (!config.partySong) return;

      const data = event.data as { message?: string; position?: number };
      if (typeof data.message !== 'string') return;
      // Position 2 is the action bar — never chat worth parsing.
      if (data.position === 2) return;

      this.handlePartyLine(extractText(data.message));
    });
  }

  start(): void {
    this.running = true;
    this.restartTimer();
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
    this.track = null;
    this.announcedId = null;
    this.lastWarnAt.clear();
  }

  /** Picks up a changed refresh interval, and fetches once under the new settings. */
  onConfigChanged(): void {
    if (!this.running) return;
    this.restartTimer();
    void this.refresh();
  }

  /**
   * The action bar segment, or null when there is nothing to paint. Read once a
   * second by the action bar hub, so it only reports held state — the fetch
   * runs on its own timer.
   */
  actionbarSegment(): string | null {
    const config = this.deps.getConfig();
    if (!this.running || !config.actionbar.enabled) return null;

    if (this.track) return formatTrack(this.track, config, this.deps.icon) || null;
    if (!config.actionbar.whenIdle) return null;
    return formatIdle(config) || null;
  }

  /** What is playing as of the last poll. Null while nothing is. */
  getTrack(): SpotifyTrack | null {
    return this.track;
  }

  /** Resolves once every fetch started so far has finished. Used by tests. */
  idle(): Promise<void> {
    return this.pending;
  }

  /** Fetches the presence now. Never rejects: problems are reported in chat. */
  refresh(): Promise<void> {
    this.pending = this.pending.then(() => this.fetchOnce());
    return this.pending;
  }

  private async fetchOnce(): Promise<void> {
    const config = this.deps.getConfig();
    const userId = config.userId.trim();
    if (!userId) {
      this.warn('no-user');
      this.forget();
      return;
    }

    try {
      const track = await this.deps.api.fetchTrack(userId);
      this.adopt(track, config);
    } catch (err) {
      const kind = err instanceof LanyardError ? err.kind : 'network';
      this.deps.log.error(`${kind}: ${(err as Error).message}`);
      this.warn(kind);
      // The last track is kept: a single failed poll is not proof that
      // playback stopped, and blanking the bar on every hiccup reads as a bug.
    }
  }

  /** Takes the poll result, announcing what changed since the previous one. */
  private adopt(track: SpotifyTrack | null, config: SpotifyConfig): void {
    if (track) {
      const isNew = track.id !== this.track?.id;
      this.track = track;
      if (this.shouldAnnounce(track, isNew, config)) {
        this.deps.sendChat([formatAnnouncement(track, config)]);
        this.announcedId = track.id;
      }
      return;
    }

    if (this.track && config.announce.enabled && config.announce.onStopped) {
      const line = formatStopped(config);
      if (line) this.deps.sendChat([line]);
    }
    this.forget();
  }

  private shouldAnnounce(track: SpotifyTrack, isNew: boolean, config: SpotifyConfig): boolean {
    if (!config.announce.enabled) return false;
    if (track.id === this.announcedId) return false;
    return config.announce.onlyOnChange ? isNew : true;
  }

  /** Drops the held track without announcing anything. */
  private forget(): void {
    this.track = null;
    this.announcedId = null;
  }

  private handlePartyLine(line: string): void {
    const message = parsePartyMessage(line);
    if (!message || message.text.toLowerCase() !== '!song') return;

    const now = Date.now();
    if (now - this.lastPartyReplyAt < PARTY_REPLY_COOLDOWN_MS) return;
    this.lastPartyReplyAt = now;

    // Answered from a fresh fetch: a poll up to refreshMs old would name the
    // track before the one actually playing.
    this.pending = this.refresh().then(() => {
      this.deps.sendCommand(`/pc ${formatPartyReply(this.track)}`);
    });
  }

  private restartTimer(): void {
    this.clearTimer();
    const config = this.deps.getConfig();
    const every = Math.max(MIN_REFRESH_MS, config.refreshMs);
    this.timer = setInterval(() => void this.refresh(), every);
    // Never hold the process open just to poll a presence.
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private warn(kind: string): void {
    const message = WARNINGS[kind];
    if (!message) return;

    const now = Date.now();
    const last = this.lastWarnAt.get(kind) ?? 0;
    if (now - last < WARN_COOLDOWN_MS) return;
    this.lastWarnAt.set(kind, now);
    this.deps.sendChat([message]);
  }

  /** `/proxal sp` — what the module is doing right now, in one block. */
  describe(): string[] {
    const config = this.deps.getConfig();
    const out = [
      '§8§m        §r §aSpotify §8§m        §r',
      '§7Module   §aON'
      + ` §8| §7user §f${config.userId || '§cnot set'}`
      + ` §8| §7every §f${Math.max(MIN_REFRESH_MS, config.refreshMs) / 1000}s`,
    ];

    if (this.track) {
      out.push(`§7Playing  §f${this.track.song} §8— §f${this.track.artist}`);
      if (this.track.album) out.push(`§7Album    §f${this.track.album}`);
    } else {
      out.push('§7Playing  §8nothing right now');
    }

    out.push(`§7Bar line ${this.actionbarSegment() ?? '§8none'}`);
    return out;
  }
}
