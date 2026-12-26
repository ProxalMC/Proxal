import { extractText } from '../_lib/ChatParser';
import type { Packets } from '../_lib/packets';
import { isPartyJoin, isPartyLeave, parsePartyInvite } from '../_lib/PartyParser';
import { PartyCounter } from './PartyCounter';
import type { PartyConfig } from './types';

/** Hypixel drops an invite after a minute, so remembering it longer only misleads. */
const INVITE_TTL_MS = 60_000;

export interface PartyEngineDeps {
  getConfig(): PartyConfig;
  /** Sends a command upstream as if the player typed it. */
  sendCommand(command: string): void;
  /** Prints a line in the player's own chat. */
  sendMessage(text: string): void;
  /** Prints the inviter's BedWars stats. Absent when BedWars is off. */
  showStats?(username: string): Promise<void>;
  now?(): number;
}

/**
 * Keeps chat channel in sync with party membership: switches to party chat on
 * joining a party, and back to all chat on leaving one. Also runs the party
 * counter over the same chat lines.
 */
export class PartyEngine {
  private deps: PartyEngineDeps;
  private counter: PartyCounter;
  private running = false;
  private now: () => number;
  /** Who invited us last, for /accept. */
  private lastInvite: { username: string; at: number } | null = null;

  constructor(deps: PartyEngineDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
    this.counter = new PartyCounter({
      getConfig: () => deps.getConfig().counter,
      sendMessage: (text: string) => deps.sendMessage(text),
    });
  }

  subscribe(packets: Packets): void {
    packets.on('s2c', 'chat', (event) => {
      if (!this.running) return;
      const config = this.deps.getConfig();

      const data = event.data as { message?: string; position?: number };
      if (typeof data.message !== 'string') return;
      // Position 2 is the action bar — never chat worth parsing.
      if (data.position === 2) return;

      const line = extractText(data.message);

      // Invites are tracked whatever the chat-syncing switch says: /accept and
      // the stats lookup are features of their own.
      const inviter = parsePartyInvite(line);
      if (inviter) {
        this.lastInvite = { username: inviter, at: this.now() };
        if (config.inviteStats) void this.showInviterStats(inviter);
      }

      if (!config.enabled) return;

      if (isPartyJoin(line)) this.deps.sendCommand('/chat p');
      else if (isPartyLeave(line)) this.deps.sendCommand('/chat a');

      this.counter.handleLine(line);
    });
  }

  /**
   * `/accept [player]` — takes a party invite. Without a name it uses the last
   * inviter, as long as Hypixel's own minute has not run out on it.
   */
  accept(username?: string): void {
    const name = username?.trim();
    if (name) {
      this.deps.sendCommand(`/party accept ${name}`);
      return;
    }

    const invite = this.lastInvite;
    if (!invite) {
      this.deps.sendMessage('§cNo party invite to accept. §7Use §f/accept <player>§7.');
      return;
    }
    if (this.now() - invite.at > INVITE_TTL_MS) {
      this.lastInvite = null;
      this.deps.sendMessage(`§cThe invite from §f${invite.username} §chas expired.`);
      return;
    }

    this.lastInvite = null;
    this.deps.sendCommand(`/party accept ${invite.username}`);
  }

  /** The stats the invite printed, or a short note when they cannot be read. */
  private async showInviterStats(username: string): Promise<void> {
    if (!this.deps.showStats) return;
    try {
      await this.deps.showStats(username);
    } catch {
      // BedWars already reports its own lookup failures in chat; a second
      // complaint from here would only duplicate them.
    }
  }

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
    this.lastInvite = null;
    this.counter.reset();
  }

  /** Drops counter state that belongs to the lobby we just left. */
  reset(): void {
    this.counter.reset();
  }
}
