import type { TeamState } from '../../src/types/state';

const PREFIX_COLOR_PATTERN = /§([0-9a-f])/i;

/**
 * A scoreboard team's § colour code. Hypixel's BedWars teams always send the
 * numeric `color` field as 15 (white) and put the real colour in `prefix`
 * instead (e.g. "§c§lR §r§c" for Red), so prefix is checked first. The
 * numeric field is still used as a fallback for teams that do set it
 * correctly (e.g. per-player rank teams in the lobby). -1 and anything
 * out of range mean "no colour" from that field.
 */
export function teamColorCode(team: { color?: number; prefix?: string }): string {
  const fromPrefix = team.prefix ? PREFIX_COLOR_PATTERN.exec(team.prefix) : null;
  if (fromPrefix) return `§${fromPrefix[1].toLowerCase()}`;

  const color = team.color;
  if (color === undefined || color < 0 || color > 15) return '';
  return `§${color.toString(16)}`;
}

/** The § code for whichever scoreboard team `username` belongs to, or '' if none. */
export function findTeamColor(username: string, teams: Map<string, TeamState>): string {
  const lower = username.toLowerCase();
  for (const team of teams.values()) {
    if ([...team.members].some(m => m.toLowerCase() === lower)) return teamColorCode(team);
  }
  return '';
}
