import { parseGameJoin, isGameQuit } from '../_lib/PartyParser';
import type { PartyCounterConfig } from './types';

export interface PartyCounterDeps {
  getConfig(): PartyCounterConfig;
  sendMessage(text: string): void;
}

const PREFIX = '§bPC';

/**
 * Counts players entering or leaving a pre-game lobby in one burst and prints
 * a single line when the burst looks like a party rather than random joins.
 */
export class PartyCounter {
  private deps: PartyCounterDeps;
  private joins = 0;
  private leaves = 0;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private leaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Lobby cap from the most recent "(n/max)" line; 0 until one is seen. */
  private lobbySize = 0;

  constructor(deps: PartyCounterDeps) {
    this.deps = deps;
  }

  /** Feeds one colour-stripped chat line to the counter. */
  handleLine(line: string): void {
    const config = this.deps.getConfig();
    if (!config.enabled) return;

    const join = parseGameJoin(line);
    if (join) {
      this.lobbySize = join.max;
      if (!config.announceJoins) return;
      this.joins++;
      this.restart('join', config.delayMs);
      return;
    }

    if (isGameQuit(line) && config.announceLeaves) {
      this.leaves++;
      this.restart('leave', config.delayMs);
    }
  }

  /** Clears counters and pending timers — used on disconnect or server switch. */
  reset(): void {
    if (this.joinTimer) clearTimeout(this.joinTimer);
    if (this.leaveTimer) clearTimeout(this.leaveTimer);
    this.joinTimer = null;
    this.leaveTimer = null;
    this.joins = 0;
    this.leaves = 0;
    this.lobbySize = 0;
  }

  private restart(kind: 'join' | 'leave', delayMs: number): void {
    const pending = kind === 'join' ? this.joinTimer : this.leaveTimer;
    if (pending) clearTimeout(pending);

    const timer = setTimeout(() => this.flush(kind), delayMs);
    // Never hold the process open just for a pending announcement.
    (timer as unknown as { unref?: () => void }).unref?.();

    if (kind === 'join') this.joinTimer = timer;
    else this.leaveTimer = timer;
  }

  private flush(kind: 'join' | 'leave'): void {
    const count = kind === 'join' ? this.joins : this.leaves;
    if (kind === 'join') {
      this.joins = 0;
      this.joinTimer = null;
    } else {
      this.leaves = 0;
      this.leaveTimer = null;
    }

    if (!shouldAnnounce(count, this.lobbySize)) return;

    const arrow = kind === 'join' ? '»' : '«';
    const color = kind === 'join' ? '§b' : '§3';
    this.deps.sendMessage(
      `${PREFIX} §8${arrow} §7Party of ${color}${count} §7${kind === 'join' ? 'joined' : 'left'}.`,
    );
  }
}

/**
 * A burst is a party when it is at least two players and no larger than one
 * team. Eight-player lobbies (solos and doubles) are skipped: there a pair
 * arriving together says nothing useful.
 */
export function shouldAnnounce(count: number, lobbySize: number): boolean {
  if (lobbySize === 8) return false;
  return count >= 2 && count <= Math.floor(lobbySize / 4);
}
