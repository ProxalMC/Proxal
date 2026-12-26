/**
 * Paces the commands Proxal sends upstream on its own.
 *
 * Nothing used to sit between an engine and the socket: BedWars fired `/who`,
 * the party engine a `/chat p` per join line, Spotify a `/pc` per track and the
 * anticheat a `/wdr` per alert, each as a raw write the moment it was decided.
 * A ten-player party joining at once therefore left as ten commands inside a
 * few milliseconds, which is indistinguishable from a spam script to a server
 * counting commands per window — and servers answer that with a kick or a ban.
 *
 * So every injected command goes through one queue here: at most `burst` of
 * them leave back to back, the rest drain one per `minGapMs`, and an automatic
 * command that repeats itself inside `dedupeWindowMs` is dropped rather than
 * queued (ten `/chat p` collapse to the one that actually changes the channel).
 *
 * This paces what Proxal adds. The player's own packets are relayed untouched —
 * they are not this queue's business and delaying them would be felt as lag.
 */

export interface OutgoingThrottleConfig {
  /** When false every command is written straight through, as it was before. */
  enabled: boolean;
  /** Minimum spacing between two queued commands. */
  minGapMs: number;
  /**
   * Upper bound on extra delay added per drained command. A queue that drains
   * on an exact cadence lines up with whatever window the server counts in;
   * spreading it keeps a long drain from sitting on that boundary.
   */
  jitterMs: number;
  /** How many commands may leave back to back before pacing kicks in. */
  burst: number;
  /** An automatic command repeated inside this window is dropped. */
  dedupeWindowMs: number;
  /** Queue cap. Past it, automatic commands are dropped instead of buffered. */
  maxQueue: number;
}

/**
 * Where a command came from. `user` is something the player typed (an alias
 * expansion, a `/proxal` passthrough): it is paced but never deduplicated or
 * dropped, because a command typed twice was meant twice. `auto` is Proxal's
 * own traffic, which is what needs the limiting.
 */
export type CommandSource = 'auto' | 'user';

interface Pending {
  command: string;
  source: CommandSource;
  /** Id of the plugin that sent it, or ''. */
  owner: string;
}

export interface OutgoingThrottleDeps {
  getConfig(): OutgoingThrottleConfig;
  /** Writes the command upstream for real. */
  send(command: string): void;
  now?(): number;
  /** Uniform in [0,1). Injected so tests get a deterministic drain. */
  random?(): number;
  onDrop?(command: string, reason: 'duplicate' | 'queue-full'): void;
}

export interface ThrottleStats {
  queued: number;
  sent: number;
  droppedDuplicate: number;
  droppedQueueFull: number;
}

/**
 * What a 1.8 server accepts as chat. It disconnects whoever sends more than 100
 * characters, a §, or a control character, and Proxal builds messages out of song
 * titles and blacklist reasons, which may hold any of them.
 */
export function legalChat(message: string): string {
  return message
    // eslint-disable-next-line no-control-regex
    .replace(/§.?|[\x00-\x1f\x7f]/g, '')
    .slice(0, 100)
    .replace(/[\ud800-\udbff]$/, ''); // half an emoji, cut in two by the slice
}

export class OutgoingThrottle {
  private deps: OutgoingThrottleDeps;
  private now: () => number;
  private random: () => number;

  private queue: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Burst budget, refilled one command per `minGapMs`. Null until the first
   * command, so constructing a throttle never has to read the config — a
   * caller holding a half-built config can still wire one up.
   */
  private tokens: number | null = null;
  private lastRefillAt: number;

  /** Command → when it last went out, for the dedupe window. */
  private lastSentAt = new Map<string, number>();

  private sentCount = 0;
  private droppedDuplicate = 0;
  private droppedQueueFull = 0;

  constructor(deps: OutgoingThrottleDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.random = deps.random ?? Math.random;
    this.lastRefillAt = this.now();
  }

  /**
   * Takes a command for delivery. Returns false when it was dropped — as a
   * duplicate of one already on its way, or because the queue is full.
   */
  submit(rawCommand: string, source: CommandSource = 'auto', owner = ''): boolean {
    const command = legalChat(rawCommand);
    const config = this.deps.getConfig();
    if (!config.enabled) {
      this.deliver(command);
      return true;
    }

    if (source === 'auto' && this.isDuplicate(command, config)) {
      this.droppedDuplicate++;
      this.deps.onDrop?.(command, 'duplicate');
      return false;
    }

    if (!this.reserveSlot({ command, source, owner }, config)) {
      this.droppedQueueFull++;
      this.deps.onDrop?.(command, 'queue-full');
      return false;
    }

    this.pump();
    return true;
  }

  /**
   * Drops everything still waiting. Called when the upstream connection goes
   * away or is switched: a command decided for the old server is meaningless
   * on the new one, and replaying a backlog into a fresh login is exactly the
   * burst this class exists to prevent.
   */
  clear(): void {
    this.queue = [];
    this.lastSentAt.clear();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // A new connection starts with its full burst budget rather than whatever
    // the previous one had left.
    this.tokens = null;
    this.lastRefillAt = this.now();
  }

  /** Takes back what a plugin still had waiting. Called when it is switched off. */
  drop(owner: string): void {
    this.queue = this.queue.filter(entry => entry.owner !== owner);
  }

  stats(): ThrottleStats {
    return {
      queued: this.queue.length,
      sent: this.sentCount,
      droppedDuplicate: this.droppedDuplicate,
      droppedQueueFull: this.droppedQueueFull,
    };
  }

  /** True while a command matching one in flight is inside the dedupe window. */
  private isDuplicate(command: string, config: OutgoingThrottleConfig): boolean {
    if (config.dedupeWindowMs <= 0) return false;
    if (this.queue.some(p => p.command === command)) return true;
    const at = this.lastSentAt.get(command);
    return at !== undefined && this.now() - at < config.dedupeWindowMs;
  }

  /**
   * Puts an entry on the queue if there is room. A full queue drops the new
   * automatic command — the older one is the one already committed to — but a
   * typed command evicts the newest automatic entry instead, so Proxal's own
   * chatter can never crowd out what the player asked for.
   */
  private reserveSlot(entry: Pending, config: OutgoingThrottleConfig): boolean {
    const cap = Math.max(1, config.maxQueue);
    if (this.queue.length < cap) {
      this.queue.push(entry);
      return true;
    }
    if (entry.source === 'auto') return false;

    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (this.queue[i]!.source === 'auto') {
        this.queue.splice(i, 1);
        this.queue.push(entry);
        return true;
      }
    }
    // Every slot is a typed command; none of them is ours to discard.
    return false;
  }

  /** Grants one token per elapsed `minGapMs`, capped at the burst size. */
  private refill(config: OutgoingThrottleConfig): void {
    const gap = Math.max(1, config.minGapMs);
    const burst = Math.max(1, config.burst);
    if (this.tokens === null) {
      this.tokens = burst;
      this.lastRefillAt = this.now();
      return;
    }

    const elapsed = this.now() - this.lastRefillAt;
    if (elapsed < gap) return;

    const earned = Math.floor(elapsed / gap);
    this.tokens = Math.min(burst, this.tokens + earned);
    this.lastRefillAt += earned * gap;
  }

  /** Sends what the budget allows, then arms a timer for the remainder. */
  private pump(): void {
    const config = this.deps.getConfig();
    this.refill(config);

    while (this.queue.length > 0 && (this.tokens ?? 0) >= 1) {
      const entry = this.queue.shift()!;
      this.tokens = (this.tokens ?? 0) - 1;
      this.lastSentAt.set(entry.command, this.now());
      this.deliver(entry.command);
    }

    this.pruneDedupe(config);

    if (this.queue.length === 0 || this.timer !== null) return;

    const gap = Math.max(1, config.minGapMs);
    const waited = Math.max(0, this.now() - this.lastRefillAt);
    const jitter = Math.max(0, config.jitterMs) * this.random();
    const delay = Math.max(1, Math.round(gap - waited + jitter));

    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, delay);
    // A pending command must never hold the process open on its own.
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  /** Forgets dedupe entries older than the window so the map cannot grow forever. */
  private pruneDedupe(config: OutgoingThrottleConfig): void {
    const cutoff = this.now() - Math.max(0, config.dedupeWindowMs);
    for (const [command, at] of this.lastSentAt) {
      if (at < cutoff) this.lastSentAt.delete(command);
    }
  }

  private deliver(command: string): void {
    this.sentCount++;
    this.deps.send(command);
  }
}
