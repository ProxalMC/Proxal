/** Which service a tag came from. Both are merged into one alert per player. */
export type TagSource = 'urchin' | 'seraph';

/** Seraph splits its data into lists; the list decides the badge colour. */
export type SeraphList = 'blacklist' | 'bot' | 'annoylist';

/**
 * A tag from either service, flattened into one shape so the formatter and the
 * tab list never have to care which API produced it.
 * `priority` is 1 for "this player is a problem" down to 3 for a soft warning.
 */
export interface BlacklistTag {
  source: TagSource;
  display: string;
  icon: string;
  /** Bare §-colour code character, without the §. */
  color: string;
  priority: number;
  reason: string | null;
  addedBy: string | null;
  addedAt: number | null;
  expiresAt: number | null;
  /** Only set for Seraph tags. */
  listType: SeraphList | null;
}

/** Everything known about one name after both services have answered. */
export interface BlacklistEntry {
  username: string;
  uuid: string | null;
  tags: BlacklistTag[];
  /** Set when a service could not be asked: no tags then does not mean clean. */
  incomplete?: boolean;
}

export interface BlacklistAlertConfig {
  enabled: boolean;
  /** Play a note block ping when a tagged player turns up. */
  sound: boolean;
  /** Wait this long before printing, so the alert lands under the stat lines. */
  delayMs: number;
}

export interface BlacklistPartyChatConfig {
  enabled: boolean;
  /** Gap between queued /pc messages, so Hypixel does not eat them. */
  delayMs: number;
}

/** What other plugins get from this one. */
export interface BlacklistService {
  /** The badge run that goes behind a name in chat, or ''. */
  chatBadges(username: string): string;
  /** Looks these players up, so that their badges are there. Never fails. */
  prefetch(usernames: string[]): Promise<void>;
}

export interface BlacklistConfig {
  urchinApiKey: string;
  seraphApiKey: string;
  cacheTtlMs: number;
  alerts: BlacklistAlertConfig;
  /**
   * Also check anyone who talks in a pre-game (waiting) lobby, not only /who
   * lists. Independent of this: whoever mentions your own name is always
   * checked, wherever that happens.
   */
  lobbyChat: boolean;
  /** Append tag badges to tab list entries. */
  tabTags: boolean;
  /**
   * Append tag badges after a tagged player's name on the lines the proxy
   * prints itself: BedWars stat lines and the team ranking. Hypixel's own
   * messages are left alone — rewriting those meant replacing the packet
   * with a plain-text reconstruction, which drops every click and hover
   * event the original line carried.
   */
  chatTags: boolean;
  partyChat: BlacklistPartyChatConfig;
}

export type BlacklistErrorKind =
  | 'no-key'
  | 'bad-key'
  | 'rate-limited'
  | 'network';
