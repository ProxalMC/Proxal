import { PacketDirection, PacketEvent, PacketHandler } from '../types/events';
import { UNSAFE_PACKETS } from '../constants';

interface HandlerEntry extends HandlerOwner {
  handler: PacketHandler;
  priority: number;
}

export interface HandlerOwner {
  /** Id of the plugin behind a handler, or '' for Proxal itself. */
  owner: string;
  /** Promises to leave the packet's fields alone, so that it can be passed on byte for byte. */
  readOnly: boolean;
}

/** A packet as it came off the wire: the id and the fields, without the length. */
export interface RawPacket {
  readonly direction: PacketDirection;
  readonly name: string;
  /** May be replaced. */
  buffer: Buffer;
  readonly cancelled: boolean;
  cancel(): void;
}
export type RawHandler = (packet: RawPacket) => void;

interface RawEntry { handler: RawHandler; priority: number; owner: string }

/** Lower priority first, then Proxal before plugins and plugins by id. So switching one off and on changes nothing. */
function byTurn(a: { priority: number; owner: string }, b: { priority: number; owner: string }): number {
  return a.priority - b.priority || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0);
}

export class PacketBus {
  private unsafeMode: boolean;
  private namedHandlers: Map<string, HandlerEntry[]>;   // key: `${direction}:${name}`
  private wildcardHandlers: Map<PacketDirection, HandlerEntry[]>;
  private rawHandlers: Record<PacketDirection, RawEntry[]> = { c2s: [], s2c: [] };

  constructor(
    unsafeMode: boolean,
    private onHandlerError: (message: string) => void = message => console.error(`[Proxal] ${message}`),
  ) {
    this.unsafeMode = unsafeMode;
    this.namedHandlers = new Map();
    this.wildcardHandlers = new Map([
      ['c2s', []],
      ['s2c', []],
    ]);
  }

  on(direction: PacketDirection, name: string, handler: PacketHandler, priority: number = 0, by: Partial<HandlerOwner> = {}): void {
    const entry: HandlerEntry = { handler, priority, owner: '', readOnly: false, ...by };
    if (name === '*') {
      const list = this.wildcardHandlers.get(direction)!;
      list.push(entry);
      list.sort(byTurn);
    } else {
      const key = `${direction}:${name}`;
      if (!this.namedHandlers.has(key)) this.namedHandlers.set(key, []);
      const list = this.namedHandlers.get(key)!;
      list.push(entry);
      list.sort(byTurn);
    }
  }

  off(direction: PacketDirection, name: string, handler: PacketHandler): void {
    if (name === '*') {
      const list = this.wildcardHandlers.get(direction)!;
      const idx = list.findIndex(e => e.handler === handler);
      if (idx !== -1) list.splice(idx, 1);
    } else {
      const key = `${direction}:${name}`;
      const list = this.namedHandlers.get(key);
      if (list) {
        const idx = list.findIndex(e => e.handler === handler);
        if (idx !== -1) list.splice(idx, 1);
      }
    }
  }

  /** Raw handlers come before all others, which then see what these made of the packet. */
  onRaw(direction: PacketDirection, handler: RawHandler, priority: number, owner = ''): void {
    this.rawHandlers[direction].push({ handler, priority, owner });
    this.rawHandlers[direction].sort(byTurn);
  }

  offRaw(direction: PacketDirection, handler: RawHandler): void {
    this.rawHandlers[direction] = this.rawHandlers[direction].filter(entry => entry.handler !== handler);
  }

  /** The bytes to go on with, or null when a handler blocked the packet. */
  dispatchRaw(direction: PacketDirection, name: string, buffer: Buffer): Buffer | null {
    const handlers = this.rawHandlers[direction];
    if (handlers.length === 0) return buffer;
    const { canModify } = this.createEvent(direction, name, {});
    let cancelled = false;
    const packet: RawPacket = {
      direction, name, buffer,
      get cancelled() { return cancelled; },
      cancel() { if (canModify) cancelled = true; },
    };
    for (const { handler } of [...handlers]) {
      try {
        handler(packet);
      } catch (err) {
        this.onHandlerError(`${direction} raw '${name}' handler failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      }
      if (cancelled) return null;
    }
    return packet.buffer;
  }

  /** How many handlers a plugin has, for the check that none is left behind. */
  countOf(owner: string): number {
    const lists = [...this.namedHandlers.values(), ...this.wildcardHandlers.values(), this.rawHandlers.c2s, this.rawHandlers.s2c];
    return lists.reduce((sum, list: Array<{ owner: string }>) => sum + list.filter(entry => entry.owner === owner).length, 0);
  }

  createEvent<T = Record<string, unknown>>(
    direction: PacketDirection,
    name: string,
    data: T,
    canModify = this.unsafeMode || !UNSAFE_PACKETS.has(name),
  ): PacketEvent<T> {
    let cancelled = false;

    return {
      direction,
      name,
      data,
      get cancelled() { return cancelled; },
      get canModify() { return canModify; },
      cancel() {
        if (!canModify) {
          console.warn(`[Proxal] PacketBus: cannot cancel packet '${name}' without --unsafe-mode`);
          return;
        }
        cancelled = true;
      },
    };
  }

  hasHandlers(direction: PacketDirection, name: string): boolean {
    const key = `${direction}:${name}`;
    const named = this.namedHandlers.get(key);
    if (named && named.length > 0) return true;
    const wildcards = this.wildcardHandlers.get(direction);
    return !!(wildcards && wildcards.length > 0);
  }

  /**
   * A handler that throws is logged and skipped. Letting it reject would drop
   * the packet, and a lost keep-alive or teleport gets the player kicked.
   * Returns whether a handler may have changed the fields. Without `wildcards` for
   * what is no packet of its own, since those handlers have seen the packet already.
   */
  async dispatch<T>(event: PacketEvent<T>, wildcards = true): Promise<boolean> {
    // Copied, because a plugin reload removes handlers while this awaits.
    const entries = [
      ...(this.namedHandlers.get(`${event.direction}:${event.name}`) ?? []),
      ...(wildcards ? this.wildcardHandlers.get(event.direction)! : []),
    ];
    let changed = false;
    for (const entry of entries) {
      if (event.cancelled) break;
      if (!entry.readOnly) changed = true;
      try {
        await (entry.handler as PacketHandler<T>)(event);
      } catch (err) {
        const reason = err instanceof Error ? (err.stack ?? err.message) : String(err);
        this.onHandlerError(`${event.direction} '${event.name}' handler failed: ${reason}`);
      }
    }
    return changed;
  }
}
