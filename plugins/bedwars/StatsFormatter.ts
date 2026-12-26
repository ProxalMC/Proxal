import type { IconLookup } from '../../src/sdk';
import { BedwarsStats, PlayerStats, StatDisplayConfig } from './types';

/** Prestige colours, one entry per 100 stars up to 1000; anything higher reuses the top rung. */
const PRESTIGE_COLORS = [
  '§7', '§f', '§6', '§b', '§2', '§3', '§4', '§d', '§9', '§5',
];

export function starColor(stars: number): string {
  const tier = Math.min(PRESTIGE_COLORS.length - 1, Math.max(0, Math.floor(stars / 100)));
  return PRESTIGE_COLORS[tier];
}

/** Green for harmless, red for dangerous — the same thresholds the reference plugin used. */
export function fkdrColor(fkdr: number): string {
  if (fkdr >= 10) return '§4';
  if (fkdr >= 5) return '§c';
  if (fkdr >= 3) return '§6';
  if (fkdr >= 1) return '§e';
  return '§a';
}

export function formatStar(stars: number): string {
  return `${starColor(stars)}[${stars}✫]`;
}

/** Screen order and menu labels for the configurable stat fields. */
export const STAT_FIELD_ORDER: ReadonlyArray<{ key: keyof StatDisplayConfig; label: string }> = [
  { key: 'stars', label: 'Stars' },
  { key: 'fkdr', label: 'FKDR' },
  { key: 'finals', label: 'Finals' },
  { key: 'wlr', label: 'WLR' },
  { key: 'wins', label: 'Wins' },
  { key: 'bblr', label: 'BBLR' },
  { key: 'beds', label: 'Beds' },
  { key: 'kdr', label: 'KDR' },
  { key: 'winstreak', label: 'Streak' },
];

/** The pack's icon in `color`, or the text label it stands in for. */
function label(icon: IconLookup | undefined, name: string, color: string, text: string): string {
  const glyph = icon?.(name);
  return glyph ? `${color}${glyph}` : text;
}

/** What marks a nicked player, in every line that names one. */
export function nickBadge(icon?: IconLookup): string {
  return label(icon, 'nick', '§7', '§8[NICK]');
}

/** Renders one field, or null when it is switched off or the data is absent. */
function renderField(key: keyof StatDisplayConfig, s: BedwarsStats, icon?: IconLookup): string | null {
  switch (key) {
    case 'stars': return formatStar(s.stars);
    case 'fkdr': return `§7FKDR ${fkdrColor(s.fkdr)}${s.fkdr.toFixed(2)}`;
    case 'finals': return `${label(icon, 'finals', '§c', '§7FK')} §f${s.finalKills}`;
    case 'wlr': return `§7WLR §f${s.wlr.toFixed(2)}`;
    case 'wins': return `${label(icon, 'wins', '§6', '§7W')} §f${s.wins}`;
    case 'bblr': return `§7BBLR §f${s.bblr.toFixed(2)}`;
    case 'beds': return `${label(icon, 'beds', '§f', '§7BB')} §f${s.bedsBroken}`;
    case 'kdr': return `§7KDR §f${s.kdr.toFixed(2)}`;
    // Hypixel drops the streak once it ends, so there is nothing to show.
    case 'winstreak': return s.winstreak === null ? null : `${label(icon, 'streak', '§6', '§7WS')} §f${s.winstreak}`;
  }
}

/**
 * One-line summary, the form used for lobby chat, mentions and /who output.
 * The username always appears; everything else follows `fields`. `nameColor`
 * lets a caller that knows the player's scoreboard team show it there,
 * falling back to plain white when there is no team to color by.
 */
export function formatStatLine(stats: PlayerStats, fields: StatDisplayConfig, nameColor = '§f', icon?: IconLookup): string {
  if (stats.nicked) {
    return `${nickBadge(icon)} §7${stats.username}`;
  }

  const parts: string[] = [];
  // Stars lead the line as a badge, the rest trail the name.
  if (fields.stars) parts.push(formatStar(stats.stars));
  parts.push(`${nameColor}${stats.username}`);

  for (const { key } of STAT_FIELD_ORDER) {
    if (key === 'stars' || !fields[key]) continue;
    const rendered = renderField(key, stats, icon);
    if (rendered) parts.push(rendered);
  }

  return parts.join(' §8| ');
}

/** Multi-line breakdown for an explicit `/proxal bw stats <player>`. */
export function formatDetailed(stats: PlayerStats, icon?: IconLookup): string[] {
  if (stats.nicked) {
    return [`${nickBadge(icon)} §7${stats.username} §8— no Hypixel data (nicked or never played)`];
  }
  const s: BedwarsStats = stats;
  return [
    `§8§m     §r ${formatStar(s.stars)} §f${s.username} §8§m     §r`,
    `§7Finals   §f${s.finalKills} §8/ §f${s.finalDeaths}   §7FKDR ${fkdrColor(s.fkdr)}${s.fkdr.toFixed(2)}`,
    `§7Wins     §f${s.wins} §8/ §f${s.losses}   §7WLR §f${s.wlr.toFixed(2)}`,
    `§7Beds     §f${s.bedsBroken} §8/ §f${s.bedsLost}   §7BBLR §f${s.bblr.toFixed(2)}`,
    `§7Kills    §f${s.kills} §8/ §f${s.deaths}   §7KDR §f${s.kdr.toFixed(2)}`,
    `§7Streak   §f${s.winstreak === null ? 'hidden' : s.winstreak}`,
  ];
}
