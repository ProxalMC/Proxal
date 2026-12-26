import { PacketBus } from './PacketBus';
import { toLegacyText } from './ChatText';

/** The action bar fades after a few seconds, so the line has to be repainted. */
export const ACTIONBAR_INTERVAL_MS = 1000;

/**
 * How long the server's own line is kept after it last arrived. Hypixel
 * repaints its bar about once a second wherever it uses one, so anything older
 * than this means the mode stopped writing there and the text is stale.
 */
export const SERVER_LINE_TTL_MS = 3000;

/** After the plugins, which may want to read or change the server's line first. */
const PRIORITY = 50;

/** Reads as a boundary next to the `§8|` a stat line already uses inside itself. */
const SEGMENT_SEPARATOR = ' §8» ';

export interface ActionbarSource {
  name: string;
  /**
   * Lower paints further left, which on a one-line bar is what "above" means:
   * the BedWars best-team line sits at 0, anything else queues up behind it.
   */
  priority: number;
  /** The segment as it should read now, or null when this source has nothing. */
  render(): string | null;
}

export interface ActionbarHubDeps {
  /** Paints one line on the action bar (chat position 2). */
  send(text: string): void;
  intervalMs?: number;
  /** Overridable so tests can drive the server-line TTL. */
  now?(): number;
}

/**
 * The single writer of the action bar. Every module that wants a piece of it
 * registers a source instead of sending its own packet — two writers on one
 * line would otherwise take turns overwriting each other once a second.
 *
 * The server is one of those writers. Most Hypixel modes outside BedWars keep
 * their own text on the bar (SkyBlock's mana, a Duels combo, the lobby hints),
 * and there the two repaints used to fight, which is why anything of ours only
 * ever stayed readable in BedWars. So the server's line is swallowed and put
 * back in front of our own segments instead: the mode keeps its bar, and
 * Spotify and friends ride along behind it in every game.
 */
export class ActionbarHub {
  private deps: ActionbarHubDeps;
  private sources: ActionbarSource[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The server's own line, as last seen, with the time it arrived. */
  private serverLine: { text: string; at: number } | null = null;
  /** Whether the last compose had anything of our own. Gates the takeover. */
  private hadOwn = false;

  constructor(deps: ActionbarHubDeps) {
    this.deps = deps;
  }

  /** Adds a source, or replaces the one registered under the same name. */
  add(source: ActionbarSource): void {
    this.sources = this.sources.filter(s => s.name !== source.name);
    this.sources.push(source);
    this.sources.sort((a, b) => a.priority - b.priority);
  }

  /**
   * Drops a source. Plugins register while they are loaded and are gone again
   * on unload, so a stale closure from an old copy of a reloaded plugin never
   * keeps painting.
   */
  remove(name: string): void {
    this.sources = this.sources.filter(s => s.name !== name);
  }

  /**
   * Watches the server's own action bar so it can be merged into ours. The
   * packet is only ever cancelled while we have something of our own to paint —
   * with nothing to add, the mode's bar is left completely alone.
   */
  subscribe(bus: PacketBus): void {
    bus.on('s2c', 'chat', (event) => {
      const data = event.data as { message?: string; position?: number };
      // Position 2 is the action bar; 0 and 1 are ordinary chat.
      if (data.position !== 2 || typeof data.message !== 'string') return;

      const text = toLegacyText(data.message);
      this.serverLine = text.trim() ? { text, at: this.now() } : null;
      if (!this.serverLine || !this.hadOwn || !event.canModify) return;

      event.cancel();
      // Repaint on the spot: the swallowed line has to be replaced in the same
      // beat, or the bar blinks empty until the next tick.
      this.tick();
    }, PRIORITY);
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.tick(), this.deps.intervalMs ?? ACTIONBAR_INTERVAL_MS);
    // Never hold the process open just to repaint an action bar.
    this.timer.unref?.();
  }

  stop(): void {
    // Held before the timer check: the line has to go even when the hub was
    // never ticking, or a stale bar comes back with the next connection.
    this.serverLine = null;
    this.hadOwn = false;
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Every source's segment, joined in priority order, behind whatever the
   * server itself last put there. Null when we have nothing of our own —
   * repainting the server's line on its own would only duplicate its work.
   */
  compose(): string | null {
    const parts: string[] = [];
    for (const source of this.sources) {
      let segment: string | null;
      try {
        segment = source.render();
      } catch {
        // One broken source must not take the whole bar down with it.
        continue;
      }
      if (segment) parts.push(segment);
    }

    this.hadOwn = parts.length > 0;
    if (parts.length === 0) return null;

    const server = this.serverSegment();
    return (server ? [server, ...parts] : parts).join(SEGMENT_SEPARATOR);
  }

  /** The server's own line while it is still current, else null. */
  private serverSegment(): string | null {
    if (!this.serverLine) return null;
    if (this.now() - this.serverLine.at > SERVER_LINE_TTL_MS) {
      this.serverLine = null;
      return null;
    }
    return this.serverLine.text;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Repaints once. Public so tests can drive it without a timer. */
  tick(): void {
    const line = this.compose();
    // Nothing to say means saying nothing: an empty line would blank whatever
    // the server itself is showing there, once a second.
    if (line) this.deps.send(line);
  }
}
