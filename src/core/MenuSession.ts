import { PacketBus } from './PacketBus';

/** How long the menu stays open without a click before it gives chat back. */
export const MENU_IDLE_MS = 30_000;
/** Lines kept while muted; anything past this is only counted. */
export const MENU_BUFFER_LIMIT = 200;

/**
 * Runs after every other chat handler (they sit at priority 0), so parsers
 * still see each line — game start, invites, /who replies — before it is held.
 */
const MUTE_PRIORITY = 1000;

type SendToClient = (name: string, data: Record<string, unknown>) => void;

/**
 * Keeps server chat out of the way while the player clicks through `/proxal`.
 *
 * Opening the menu starts muting; every further menu screen keeps it open.
 * Muted lines are held, not thrown away, and can be replayed once the menu
 * closes. The action bar (position 2) is never touched.
 */
export class MenuSession {
  private open = false;
  private buffer: Record<string, unknown>[] = [];
  private dropped = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    bus: PacketBus,
    private readonly sendToClient: SendToClient,
    private readonly idleMs: number = MENU_IDLE_MS,
  ) {
    bus.on('s2c', 'chat', (event) => {
      if (!this.open) return;
      const data = event.data as Record<string, unknown>;
      // Chat signed by a player cannot be held back.
      if (data['position'] === 2 || !event.canModify) return;
      if (this.buffer.length < MENU_BUFFER_LIMIT) {
        this.buffer.push({ ...data });
      } else {
        this.dropped++;
      }
      event.cancel();
    }, MUTE_PRIORITY);
  }

  isOpen(): boolean {
    return this.open;
  }

  /** Opens the menu, or keeps an open one alive. A fresh open drops the old buffer. */
  touch(): void {
    if (!this.open) {
      this.open = true;
      this.buffer = [];
      this.dropped = 0;
    }
    this.restartTimer();
  }

  /** Stops muting and offers the held lines back, if there are any. */
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.clearTimer();

    const held = this.buffer.length + this.dropped;
    const components: Array<Record<string, unknown>> = [{ text: '§8[§cProxal§8] §7Menu closed' }];
    if (this.buffer.length > 0) {
      components.push({
        text: ` §8· §e[Show ${held} hidden message${held === 1 ? '' : 's'}]`,
        clickEvent: { action: 'run_command', value: '/proxal menu replay' },
        hoverEvent: { action: 'show_text', value: '§7Server chat that arrived while the menu was open' },
      });
    }
    this.sendToClient('chat', { message: JSON.stringify(components), position: 0 });
  }

  /** Writes the held lines out as they arrived. Returns how many were sent. */
  replay(): number {
    const lines = this.buffer;
    const dropped = this.dropped;
    this.buffer = [];
    this.dropped = 0;
    for (const data of lines) this.sendToClient('chat', data);
    if (dropped > 0) {
      this.sendToClient('chat', {
        message: JSON.stringify({ text: `§8+${dropped} more were dropped.` }),
        position: 0,
      });
    }
    return lines.length;
  }

  private restartTimer(): void {
    this.clearTimer();
    this.timer = setTimeout(() => this.close(), this.idleMs);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
