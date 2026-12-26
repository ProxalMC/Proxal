import type { IconLookup } from '../../src/sdk';
import { PlayerStats, ThreatWeights } from './types';
import { nickBadge } from './StatsFormatter';

/** Values a stat has to reach to score a full 1.0. Above the cap everything reads as maximum threat. */
const CAPS = { fkdr: 10, stars: 500, wlr: 5 };

export interface RankedMember {
  username: string;
  stats: PlayerStats;
  /** 0-100, this player alone. */
  threat: number;
  /** Blacklist badge run, or '' when they carry no tags. */
  badges: string;
}

export interface RankedTeam {
  /** Scoreboard team name, e.g. "Red". */
  name: string;
  /** § code, or '' when the team has no colour set. */
  color: string;
  members: RankedMember[];
  /** 0-100, the mean of the team's known players. */
  threat: number;
  isOwnTeam: boolean;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 0-100 threat for one player. Nicks score 50: unknown is neither safe nor safe to ignore. */
export function playerThreat(stats: PlayerStats, weights: ThreatWeights): number {
  if (stats.nicked) return 50;

  const total = weights.fkdr + weights.stars + weights.wlr;
  if (total <= 0) return 0;

  const score =
    weights.fkdr * clamp01(stats.fkdr / CAPS.fkdr) +
    weights.stars * clamp01(stats.stars / CAPS.stars) +
    weights.wlr * clamp01(stats.wlr / CAPS.wlr);

  return Math.round((score / total) * 1000) / 10;
}

export function threatColor(threat: number): string {
  if (threat >= 70) return '§4';
  if (threat >= 50) return '§c';
  if (threat >= 30) return '§6';
  if (threat >= 15) return '§e';
  return '§a';
}

export interface RankTeamsOptions {
  /** Scoreboard team name → its colour and member usernames. */
  teams: Map<string, { color: string; usernames: string[] }>;
  statsByName: Map<string, PlayerStats>;
  weights: ThreatWeights;
  /** Used to mark (and optionally drop) your own team. */
  selfName: string;
  showOwnTeam: boolean;
  maxTeams: number;
  /**
   * Lowercased team labels the sidebar marks as yours. While nicked, the roster
   * carries the nick rather than selfName, so the name match alone misses it.
   */
  ownTeams?: ReadonlySet<string>;
  /** Optional: blacklist badge run for a username, appended after their line. */
  badgesFor?(username: string): string;
}

/**
 * Ranks teams most dangerous first. Teams whose members are all unknown to the
 * stats map are dropped — they are usually scoreboard artefacts, not real teams.
 */
export function rankTeams(options: RankTeamsOptions): RankedTeam[] {
  const { teams, statsByName, weights, selfName, showOwnTeam, maxTeams, ownTeams, badgesFor } = options;
  const ranked: RankedTeam[] = [];

  const self = selfName.toLowerCase();

  for (const [name, { color, usernames }] of teams) {
    const isOwnTeam = ownTeams?.has(name.toLowerCase()) === true
      || usernames.some(u => u.toLowerCase() === self);
    if (isOwnTeam && !showOwnTeam) continue;

    const members: RankedMember[] = [];
    for (const username of usernames) {
      // Belt and braces: if the own team was not identified above, the player
      // still must not appear in someone else's roster.
      if (!showOwnTeam && username.toLowerCase() === self) continue;
      const stats = statsByName.get(username);
      if (!stats) continue;
      members.push({ username, stats, threat: playerThreat(stats, weights), badges: badgesFor?.(username) ?? '' });
    }
    if (members.length === 0) continue;

    members.sort((a, b) => b.threat - a.threat);

    const threat = members.reduce((sum, m) => sum + m.threat, 0) / members.length;
    ranked.push({ name, color, members, threat: Math.round(threat * 10) / 10, isOwnTeam });
  }

  ranked.sort((a, b) => b.threat - a.threat);
  return maxTeams > 0 ? ranked.slice(0, maxTeams) : ranked;
}

export function formatRanking(ranked: RankedTeam[], icon?: IconLookup): string[] {
  if (ranked.length === 0) return ['§7No team data to rank.'];

  const lines = ['§8§m      §r §cTeam threat §8§m      §r'];
  ranked.forEach((team, index) => {
    const marker = team.isOwnTeam ? ' §8(you)' : '';
    const nameColor = team.color || '§f';
    lines.push(`§7${index + 1}. ${nameColor}${team.name}${marker} §8— ${threatColor(team.threat)}${team.threat.toFixed(1)}`);
    for (const member of team.members) {
      const label = member.stats.nicked
        ? nickBadge(icon)
        : `§7${member.stats.stars}✫ §7FKDR §f${member.stats.fkdr.toFixed(2)}`;
      const badgeSuffix = member.badges ? ` ${member.badges}` : '';
      lines.push(`   §8• ${nameColor}${member.username} §8${label}${badgeSuffix}`);
    }
  });
  return lines;
}
