/**
 * Telling a private BedWars game apart from a public one.
 *
 * A private game is somebody's own lobby: the roster is a party, the stats
 * behind it are usually irrelevant, and painting threat rankings, tab stats
 * and an action bar over a game played with friends is noise at best. Worse,
 * every private game still costs a `/who` upstream and a full round of API
 * lookups for names we already know.
 *
 * Hypixel sends no "this is private" flag, so four things give it away:
 *
 * - The party announces it once, when somebody switches it. That then holds for
 *   the party until it is switched back or the party is over.
 * - A private queue only has room for the party. "(1/4)" in Doubles, which seats
 *   sixteen, is private even for someone who joined the party after the
 *   announcement.
 * - The scoreboard has a [P] behind the server's name.
 * - A server line that says so, matched by the markers below: on the
 *   colour-stripped line, case-insensitively, as substrings. Other wordings can
 *   be added in the config; see `privateGameMarkers`.
 */
import { stripColor } from '../_lib/ChatParser';

/** Matched case-insensitively as substrings of the colour-stripped line. */
export const DEFAULT_PRIVATE_GAME_MARKERS = [
  'private game',
  'privategame',
  'this game is private',
  'the host of this game',
  'you are the host',
];

// A line that opens with a name and ':' or ' » ' was typed by a player, as
// were the channel-prefixed ones. Without this, anyone who says "private game"
// in a public lobby would switch the module off for the rest of the game —
// which is exactly the sort of thing lobby chat does on purpose.
const PLAYER_LINE = /^[>\s]*(?:\[[^\]]*\]\s*)*[A-Za-z0-9_]{3,16}\s*(?::| »)/;
const CHANNEL_PREFIXES = ['from ', 'to ', 'guild >', 'party >', 'officer >', 'co-op >'];

const PARTY_SWITCH = /^(?:\[[^\]]+\] )?\w{1,16} (enabled|disabled) Private Game$/m;
// Also a new leader or a new party: whether those are private is not known yet.
const PARTY_OVER = new RegExp([
  '^You left the party',
  '^You are not (?:currently )?in a party',
  '^You have been kicked from the party',
  "^You have joined .+ party!",
  '^The party was (?:disbanded|transferred)',
  '^(?:\\[[^\\]]+\\] )?\\w{1,16} has disbanded the party!',
].join('|'), 'm');

/** Whether the party is private after this message, or null when it does not say. */
export function partyPrivacy(message: string): boolean | null {
  const match = PARTY_SWITCH.exec(message);
  if (match) return match[1] === 'enabled';
  return PARTY_OVER.test(message) ? false : null;
}

const NUMBERS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, EIGHT: 8 };

/** Mode and map in a /locraw reply, both null outside a BedWars game. Null when the line is not one. */
export function parseLocraw(line: string): { mode: string | null; map: string | null } | null {
  if (!line.startsWith('{"server":')) return null;
  try {
    const { gametype, mode, map } = JSON.parse(line) as { gametype?: string; mode?: string; map?: string };
    return gametype === 'BEDWARS' && mode ? { mode, map: map ?? null } : { mode: null, map: null };
  } catch {
    return null;
  }
}

/** How many players a public game seats: BEDWARS_EIGHT_TWO is eight teams of two. */
function publicSize(mode: string): number | undefined {
  if (mode.startsWith('BEDWARS_CASTLE')) return 40;
  const [, teams, players] = mode.split('_');
  return NUMBERS[teams] * NUMBERS[players] || undefined;
}

/** Every size a public queue can have. */
const PUBLIC_SIZES = [2, 8, 12, 16, 40];

/** Whether a BedWars queue for `max` players is private, or 'ask' when that takes the mode. */
export function privateBySize(max: number, mode: string | null): boolean | 'ask' {
  if (mode !== null) return max < (publicSize(mode) ?? 0);
  if (!PUBLIC_SIZES.includes(max)) return true;
  return max < 16 ? 'ask' : false;
}

/** True when the line is something a player typed rather than a server banner. */
export function isPlayerAuthored(line: string): boolean {
  const trimmed = stripColor(line).trim();
  const lower = trimmed.toLowerCase();
  if (CHANNEL_PREFIXES.some(prefix => lower.startsWith(prefix))) return true;
  return PLAYER_LINE.test(trimmed);
}

/**
 * True when this server line announces a private game.
 *
 * `extraMarkers` comes from the config and is added to the defaults rather
 * than replacing them, so a user adding the one wording they actually see does
 * not silently lose the others.
 */
export function isPrivateGameLine(line: string, extraMarkers: string[] = []): boolean {
  if (isPlayerAuthored(line)) return false;
  // Names a private game, but says that it is over.
  if (line.includes('in your private game has left')) return false;

  const haystack = stripColor(line).toLowerCase();
  const markers = [...DEFAULT_PRIVATE_GAME_MARKERS, ...extraMarkers];
  return markers.some((marker) => {
    const needle = marker.trim().toLowerCase();
    return needle.length > 0 && haystack.includes(needle);
  });
}

/**
 * A multi-line chat message counts as private when any one of its lines does.
 * Hypixel's banners arrive as a single packet with the rule, the title and the
 * body in it, so the marker is rarely on a line of its own.
 */
export function messageAnnouncesPrivateGame(message: string, extraMarkers: string[] = []): boolean {
  return message.split('\n').some(line => isPrivateGameLine(line, extraMarkers));
}
