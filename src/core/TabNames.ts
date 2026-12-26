import { TabListEntry } from '../types/state';
import { toLegacyText } from './ChatText';
import { PacketBus } from './PacketBus';
import { playerInfoAction } from './PlayerInfo';

/** After the plugins, so that a name one of them wrote into the packet itself is not lost. */
const PRIORITY = 50;

export interface TabName {
  /** Stands in place of the name. The first plugin to give one wins. */
  name?: string;
  /** Goes behind the name, after those of the plugins before. */
  suffix?: string;
}

export interface TabNameSource {
  owner: string;
  priority: number;
  render(username: string): TabName | null;
}

/**
 * The single writer of the names in the tab list. Several plugins have something
 * to add to the same entry, and none could tell what to put back when it is
 * switched off while another is still on.
 */
export class TabNames {
  private sources: TabNameSource[] = [];
  /** Entries that do not read as the server wants them to. */
  private painted = new Set<string>();

  constructor(private deps: {
    bus: PacketBus;
    /** As the server sent them. */
    tabList(): Map<string, TabListEntry>;
    sendToClient(name: string, data: Record<string, unknown>): void;
  }) {}

  add(source: TabNameSource): void {
    if (this.sources.length === 0) this.deps.bus.on('s2c', 'player_info', this.onPlayerInfo, PRIORITY);
    this.sources.push(source);
    this.sources.sort((a, b) => a.priority - b.priority || (a.owner < b.owner ? -1 : 1));
  }

  remove(owner: string): void {
    this.sources = this.sources.filter(source => source.owner !== owner);
    this.refresh();
    if (this.sources.length === 0) this.deps.bus.off('s2c', 'player_info', this.onPlayerInfo);
  }

  /** Forgets what was painted: the client starts over with a new tab list. */
  forget(): void {
    this.painted.clear();
  }

  /**
   * Paints one entry again, or all of them, for a change that came without a
   * packet. False when the client's tab list has no such player.
   */
  refresh(username?: string): boolean {
    const wanted = username?.toLowerCase();
    const entries = [...this.deps.tabList().values()].filter(entry => wanted === undefined || entry.name.toLowerCase() === wanted);
    const data: Array<{ uuid: string; displayName: string | null }> = [];
    for (const entry of entries) {
      const rendered = this.render(entry.name, entry.displayName);
      if (rendered === null && !this.painted.has(entry.uuid)) continue;
      if (rendered === null) this.painted.delete(entry.uuid);
      else this.painted.add(entry.uuid);
      data.push({ uuid: entry.uuid, displayName: rendered ?? entry.displayName });
    }
    if (data.length > 0) this.deps.sendToClient('player_info', { action: 'update_display_name', data });
    return entries.length > 0;
  }

  /** The entry as JSON text, or null to leave it to the server. */
  private render(username: string, displayName: string | null): string | null {
    let name: string | undefined;
    let suffix = '';
    for (const source of this.sources) {
      const part = source.render(username);
      name ??= part?.name;
      if (part?.suffix) suffix += ` ${part.suffix}`;
    }
    if (name === undefined && !suffix) return null;
    return JSON.stringify({ text: (name ?? (displayName ? toLegacyText(displayName) : username)) + suffix });
  }

  private onPlayerInfo = (event: { data: Record<string, unknown> }): void => {
    const { action: rawAction, data: entries } = event.data;
    const action = playerInfoAction(rawAction);
    if (!Array.isArray(entries)) return;
    for (const entry of entries as Array<Record<string, unknown>>) {
      const uuid = (entry['uuid'] ?? entry['UUID']) as string;
      if (action === 'remove_player') this.painted.delete(uuid);
      if (action !== 'add_player' && action !== 'update_display_name') continue;
      // A display-name update carries no username.
      const username = (entry['name'] as string | undefined) ?? this.deps.tabList().get(uuid)?.name;
      const rendered = username === undefined ? null : this.render(username, (entry['displayName'] as string | null) ?? null);
      if (rendered === null) {
        this.painted.delete(uuid);
        continue;
      }
      entry['displayName'] = rendered;
      this.painted.add(uuid);
    }
  };
}
