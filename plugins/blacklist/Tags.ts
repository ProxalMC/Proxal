import { BlacklistTag, SeraphList } from './types';
import type { ChatComponent } from '../../src/sdk';
import { UrchinTag } from './UrchinApi';
import { SeraphTag } from './SeraphApi';
import type { IconLookup } from '../../src/sdk';

interface TagDef {
  display: string;
  icon: string;
  color: string;
  priority: number;
}

/** Urchin's tag types, as the v3 API names them. */
export const URCHIN_TAGS: Record<string, TagDef> = {
  sniper:            { display: 'Sniper',            icon: 'S',   color: 'c', priority: 1 },
  blatant_cheater:   { display: 'Blatant Cheater',   icon: 'BC',  color: '6', priority: 1 },
  closet_cheater:    { display: 'Closet Cheater',    icon: 'CC',  color: '6', priority: 1 },
  confirmed_cheater: { display: 'Confirmed Cheater', icon: 'CCC', color: '5', priority: 1 },
  replays_needed:    { display: 'Replays Needed',    icon: 'RN',  color: '7', priority: 2 },
  caution:           { display: 'Caution',           icon: 'C',   color: '7', priority: 3 },
};

const UNKNOWN_TAG: TagDef = { display: 'Unknown', icon: '?', color: 'f', priority: 99 };

/** Seraph reports free-form types, so the icon is derived from the words in it. */
export function seraphIcon(reportType: string): string {
  const lower = reportType.toLowerCase();
  if (lower.includes('cheating_blatant') || lower.includes('blatant')) return 'BC';
  if (lower.includes('cheating_closet') || lower.includes('closet')) return 'CC';
  if (lower.includes('sniping_potential') || lower.includes('potential_sniper')) return 'PS';
  if (lower.includes('sniper_legit') || lower.includes('legit_sniper')) return 'SL';
  if (lower.includes('sniping') || lower.includes('sniper')) return 'S';
  if (lower.includes('alt')) return 'ALT';
  if (lower.includes('bot')) return 'BOT';
  if (lower.includes('annoy')) return 'A';
  if (lower.includes('caution')) return 'C';
  // Initials of whatever it is, so an unmapped type still reads as something.
  return reportType.split(/[\s_]+/).map(w => w[0] ?? '').join('').toUpperCase().slice(0, 3) || '?';
}

export function seraphColor(list: SeraphList): string {
  switch (list) {
    case 'bot': return '4';
    case 'annoylist': return 'e';
    default: return 'c';
  }
}

export function normalizeUrchinTag(tag: UrchinTag): BlacklistTag {
  const def = URCHIN_TAGS[tag.tag_type] ?? UNKNOWN_TAG;
  return {
    source: 'urchin',
    display: def.display,
    icon: def.icon,
    color: def.color,
    priority: def.priority,
    reason: tag.reason ?? null,
    addedBy: tag.added_by_username ?? null,
    addedAt: typeof tag.added_on === 'number' ? tag.added_on : null,
    expiresAt: typeof tag.expires_at === 'number' ? tag.expires_at : null,
    listType: null,
  };
}

export function normalizeSeraphTag(tag: SeraphTag): BlacklistTag {
  const display = tag.verified ? `${tag.reportType} (verified)` : tag.reportType;
  return {
    source: 'seraph',
    display,
    icon: seraphIcon(tag.reportType),
    color: seraphColor(tag.list),
    // An annoylist entry is a nuisance, not a threat; everything else is.
    priority: tag.list === 'annoylist' ? 3 : 1,
    reason: tag.reason,
    addedBy: tag.tagger,
    addedAt: tag.addedAt,
    expiresAt: null,
    listType: tag.list,
  };
}

/** Worst first, so the leading badge is the one worth reacting to. */
export function sortTags(tags: BlacklistTag[]): BlacklistTag[] {
  return [...tags].sort((a, b) => a.priority - b.priority);
}

function plural(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? '' : 's'}`;
}

const UNITS: ReadonlyArray<{ secs: number; name: string }> = [
  { secs: 31_536_000, name: 'year' },
  { secs: 2_592_000, name: 'month' },
  { secs: 86_400, name: 'day' },
  { secs: 3_600, name: 'hour' },
  { secs: 60, name: 'minute' },
];

function relative(seconds: number, floor: string): string {
  if (seconds < 60) return floor;
  for (const { secs, name } of UNITS) {
    const value = Math.floor(seconds / secs);
    if (value >= 1) return plural(value, name);
  }
  return floor;
}

export function timeAgo(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.floor((now - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  return `${relative(seconds, 'just now')} ago`;
}

export function expiry(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.floor((timestamp - now) / 1000);
  if (seconds <= 0) return 'Expired';
  return `Expires in ${relative(seconds, 'under a minute')}`;
}

/**
 * `§8[§cS§8][§6BC§8]` — the badge run used in chat and on tab entries.
 *
 * With a lookup, a mapped code becomes a bare resource-pack glyph: the brackets
 * exist to frame two- and three-letter codes, and an icon brings its own frame.
 * Client-side display only — see `buildPartyMessage` for why.
 */
export function formatBadges(tags: BlacklistTag[], glyphFor?: IconLookup): string {
  return sortTags(tags).map(tag => {
    const glyph = glyphFor?.(tag.icon) ?? null;
    return glyph ? `§${tag.color}${glyph}` : `§8[§${tag.color}${tag.icon}§8]`;
  }).join('') + '§r';
}

/** The hover text behind an alert: every tag, with its source, reason and age. */
export function buildHover(tags: BlacklistTag[], now: number = Date.now()): string {
  const lines = ['§5§lBlacklist Tags', '§7§m-----------------------------§r'];
  sortTags(tags).forEach((tag, index) => {
    const source = tag.source === 'urchin' ? '§dUrchin' : '§cSeraph';
    lines.push(`${source} §8- §${tag.color}${tag.display} [${tag.icon}]`);
    if (tag.reason) lines.push(`§9"${tag.reason}"`);
    const by = tag.addedBy ? ` by §7@${tag.addedBy}§8` : '';
    if (tag.addedAt !== null) lines.push(`§7- Added${by} ${timeAgo(tag.addedAt, now)}`);
    else if (by) lines.push(`§7- Added${by}`);
    if (tag.expiresAt !== null) lines.push(`§8- ${expiry(tag.expiresAt, now)}`);
    if (index < tags.length - 1) lines.push('');
  });
  lines.push('§8Click to paste the tags in chat');
  return lines.join('\n');
}

/** One clickable alert line for a tagged player. */
export function buildAlert(
  username: string,
  tags: BlacklistTag[],
  now: number = Date.now(),
  glyphFor?: IconLookup,
): ChatComponent[] {
  const sorted = sortTags(tags);
  const hover = buildHover(sorted, now);
  // Deliberately ASCII: the click pastes this into the player's chat box, from
  // where it can be sent to the server.
  const paste = sorted
    .map(tag => `[${tag.icon}] ${tag.display}${tag.reason ? ` — "${tag.reason}"` : ''}`)
    .join(' | ');

  return [
    { text: `§5§lBL §r§f${username} ` },
    {
      text: formatBadges(sorted, glyphFor),
      hoverEvent: { action: 'show_text', value: hover },
      clickEvent: { action: 'suggest_command', value: `⚠ ${username} ${paste}` },
    },
  ];
}

/** The short line forwarded to party chat; no colours, since /pc strips them. */
export function buildPartyMessage(username: string, tags: BlacklistTag[]): string {
  const sorted = sortTags(tags);
  const icons = sorted.map(tag => `[${tag.icon}]`).join('');
  const reason = sorted[0]?.reason ? ` ${sorted[0].reason}` : '';
  return `${username} ${icons}${reason}`.trim();
}
