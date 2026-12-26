import { describe, it, expect } from 'vitest';
import {
  formatRanking, playerThreat, rankTeams, threatColor,
} from '../plugins/bedwars/TeamRanking';
import { formatDetailed, formatStatLine, fkdrColor, starColor } from '../plugins/bedwars/StatsFormatter';
import { findTeamColor, teamColorCode } from '../plugins/_lib/teams';
import { defaultsOf } from './helpers/plugin';
import { BedwarsConfig, BedwarsStats, PlayerStats, StatDisplayConfig, ThreatWeights } from '../plugins/bedwars/types';
import { TeamState } from '../src/types/state';

function team(name: string, color: number, members: string[]): TeamState {
  return {
    name, displayName: name, prefix: '', suffix: '',
    friendlyFire: 0, nameTagVisibility: 'always', color,
    members: new Set(members),
  };
}

const WEIGHTS: ThreatWeights = { fkdr: 0.5, stars: 0.3, wlr: 0.2 };
const DISPLAY: StatDisplayConfig = defaultsOf<BedwarsConfig>('bedwars').display;

function fields(over: Partial<StatDisplayConfig> = {}): StatDisplayConfig {
  return { ...DISPLAY, ...over };
}

function stats(username: string, over: Partial<BedwarsStats> = {}): BedwarsStats {
  return {
    nicked: false,
    uuid: username,
    username,
    stars: 100,
    finalKills: 100, finalDeaths: 100, fkdr: 1,
    wins: 50, losses: 50, wlr: 1,
    bedsBroken: 40, bedsLost: 40, bblr: 1,
    kills: 200, deaths: 200, kdr: 1,
    winstreak: null,
    ...over,
  };
}

describe('teamColorCode', () => {
  it('maps 0-15 to the matching § code when there is no prefix colour', () => {
    expect(teamColorCode({ color: 0 })).toBe('§0');
    expect(teamColorCode({ color: 9 })).toBe('§9');
    expect(teamColorCode({ color: 15 })).toBe('§f');
  });

  it('treats -1, out-of-range and undefined as no colour', () => {
    expect(teamColorCode({ color: -1 })).toBe('');
    expect(teamColorCode({ color: 16 })).toBe('');
    expect(teamColorCode({ color: undefined })).toBe('');
  });

  it('prefers the colour embedded in prefix, as BedWars teams always send color:15', () => {
    expect(teamColorCode({ color: 15, prefix: '§c§lR §r§c' })).toBe('§c');
    expect(teamColorCode({ color: 15, prefix: '§9§lB §r§9' })).toBe('§9');
  });

  it('falls back to the numeric field when prefix has no colour code', () => {
    expect(teamColorCode({ color: 10, prefix: '  ' })).toBe('§a');
  });
});

describe('findTeamColor', () => {
  it('finds the colour of the team a player belongs to', () => {
    const teams = new Map([['Red', team('Red', 12, ['Alice', 'Bob'])]]);
    expect(findTeamColor('alice', teams)).toBe('§c');
  });

  it('returns an empty string for a player on no team', () => {
    const teams = new Map([['Red', team('Red', 12, ['Alice'])]]);
    expect(findTeamColor('Ghost', teams)).toBe('');
  });
});

describe('playerThreat', () => {
  it('scores a maxed-out player at 100', () => {
    const monster = stats('Pro', { fkdr: 20, stars: 1000, wlr: 10 });
    expect(playerThreat(monster, WEIGHTS)).toBe(100);
  });

  it('scores a fresh account near zero', () => {
    const fresh = stats('New', { fkdr: 0, stars: 1, wlr: 0 });
    expect(playerThreat(fresh, WEIGHTS)).toBeLessThan(1);
  });

  it('treats a nick as an even 50 — unknown is not the same as harmless', () => {
    expect(playerThreat({ nicked: true, username: 'Nick' }, WEIGHTS)).toBe(50);
  });

  it('ranks a higher FKDR above a lower one, all else equal', () => {
    const low = playerThreat(stats('a', { fkdr: 1 }), WEIGHTS);
    const high = playerThreat(stats('b', { fkdr: 8 }), WEIGHTS);
    expect(high).toBeGreaterThan(low);
  });

  it('returns 0 rather than NaN when every weight is zero', () => {
    expect(playerThreat(stats('a'), { fkdr: 0, stars: 0, wlr: 0 })).toBe(0);
  });
});

describe('rankTeams', () => {
  const statsByName = new Map<string, PlayerStats>([
    ['Weak1', stats('Weak1', { fkdr: 0.5, stars: 10, wlr: 0.4 })],
    ['Weak2', stats('Weak2', { fkdr: 0.8, stars: 20, wlr: 0.5 })],
    ['Strong1', stats('Strong1', { fkdr: 12, stars: 700, wlr: 6 })],
    ['Me', stats('Me', { fkdr: 3, stars: 200, wlr: 2 })],
  ]);

  const teams = new Map<string, { color: string; usernames: string[] }>([
    ['Blue', { color: '§9', usernames: ['Weak1', 'Weak2'] }],
    ['Red', { color: '§c', usernames: ['Strong1'] }],
    ['Green', { color: '§a', usernames: ['Me'] }],
    ['Spectators', { color: '', usernames: ['GhostPlayer'] }],
  ]);

  const base = { teams, statsByName, weights: WEIGHTS, selfName: 'Me', showOwnTeam: true, maxTeams: 8 };

  it('puts the most dangerous team first', () => {
    const ranked = rankTeams(base);
    expect(ranked[0].name).toBe('Red');
  });

  it('drops teams whose members have no stats at all', () => {
    expect(rankTeams(base).map(t => t.name)).not.toContain('Spectators');
  });

  it('marks your own team', () => {
    const own = rankTeams(base).find(t => t.name === 'Green');
    expect(own?.isOwnTeam).toBe(true);
  });

  it('hides your own team when showOwnTeam is off', () => {
    const ranked = rankTeams({ ...base, showOwnTeam: false });
    expect(ranked.map(t => t.name)).not.toContain('Green');
  });

  it('hides you personally, even if your team was not identified', () => {
    // 'Me' sits on a team alongside others, so the team itself is not dropped.
    const mixed = new Map<string, { color: string; usernames: string[] }>([
      ['Red', { color: '§c', usernames: ['Strong1', 'Me'] }],
    ]);
    const ranked = rankTeams({ ...base, teams: mixed, showOwnTeam: false, selfName: 'nobody' });
    expect(ranked[0].members.map(m => m.username)).toContain('Me');

    const hidden = rankTeams({ ...base, teams: mixed, showOwnTeam: false });
    expect(hidden.map(t => t.name)).not.toContain('Red');
  });

  it('respects maxTeams', () => {
    expect(rankTeams({ ...base, maxTeams: 1 })).toHaveLength(1);
  });

  it('sorts members within a team by threat', () => {
    const blue = rankTeams(base).find(t => t.name === 'Blue')!;
    expect(blue.members[0].username).toBe('Weak2');
  });

  it('averages rather than sums, so a big team is not automatically scarier', () => {
    const solo = rankTeams(base).find(t => t.name === 'Red')!;
    const duo = rankTeams(base).find(t => t.name === 'Blue')!;
    expect(solo.threat).toBeGreaterThan(duo.threat);
  });

  it('attaches a badge run per member when badgesFor is given', () => {
    const badged = rankTeams({ ...base, badgesFor: (u) => (u === 'Strong1' ? '§8[§cS§8]§r' : '') });
    const red = badged.find(t => t.name === 'Red')!;
    expect(red.members[0].badges).toBe('§8[§cS§8]§r');

    const blue = badged.find(t => t.name === 'Blue')!;
    expect(blue.members.every(m => m.badges === '')).toBe(true);
  });

  it('defaults every member to an empty badge run without badgesFor', () => {
    const ranked = rankTeams(base);
    expect(ranked.every(t => t.members.every(m => m.badges === ''))).toBe(true);
  });
});

describe('formatRanking', () => {
  it('says so plainly when there is nothing to rank', () => {
    expect(formatRanking([])).toEqual(['§7No team data to rank.']);
  });

  it('numbers the teams and lists their members', () => {
    const ranked = rankTeams({
      teams: new Map([['Red', { color: '§c', usernames: ['Strong1'] }]]),
      statsByName: new Map([['Strong1', stats('Strong1', { fkdr: 9 })]]),
      weights: WEIGHTS,
      selfName: 'Me',
      showOwnTeam: true,
      maxTeams: 4,
    });
    const text = formatRanking(ranked).join('\n');
    expect(text).toContain('1. §cRed');
    expect(text).toContain('Strong1');
  });

  it('falls back to white when a team has no colour', () => {
    const ranked = rankTeams({
      teams: new Map([['Red', { color: '', usernames: ['Strong1'] }]]),
      statsByName: new Map([['Strong1', stats('Strong1', { fkdr: 9 })]]),
      weights: WEIGHTS,
      selfName: 'Me',
      showOwnTeam: true,
      maxTeams: 4,
    });
    expect(formatRanking(ranked).join('\n')).toContain('1. §fRed');
  });

  it('appends the badge run right after a member with tags', () => {
    const ranked = rankTeams({
      teams: new Map([['Red', { color: '§c', usernames: ['Strong1'] }]]),
      statsByName: new Map([['Strong1', stats('Strong1', { fkdr: 9 })]]),
      weights: WEIGHTS,
      selfName: 'Me',
      showOwnTeam: true,
      maxTeams: 4,
      badgesFor: () => '§8[§cS§8]§r',
    });
    const line = formatRanking(ranked).find(l => l.includes('Strong1'))!;
    expect(line.endsWith('§8[§cS§8]§r')).toBe(true);
  });
});

describe('with the icon pack', () => {
  const icon = (name: string): string => `<${name}>`;

  it('puts icons in place of the short labels and leaves ratios as text', () => {
    const line = formatStatLine(stats('A', { winstreak: 7 }), fields({ finals: true, wins: true }), '§f', icon);
    expect(line).toContain('§c<finals> §f100');
    expect(line).toContain('§6<wins> §f50');
    expect(line).toContain('§f<beds> §f40');
    expect(line).toContain('§6<streak> §f7');
    expect(line).toContain('§7FKDR');
  });

  it('marks a nick with the mask in every line', () => {
    const nick: PlayerStats = { nicked: true, username: 'N' };
    const ranked = [{ name: 'Red', color: '§c', threat: 50, isOwnTeam: false, members: [{ username: 'N', stats: nick, threat: 50, badges: '' }] }];
    for (const text of [formatStatLine(nick, DISPLAY, '§f', icon), formatDetailed(nick, icon)[0]!, formatRanking(ranked, icon).join()]) {
      expect(text).toContain('§7<nick>');
      expect(text).not.toContain('[NICK]');
    }
  });
});

describe('formatters', () => {
  it('colours a nick line distinctly and never claims stats for it', () => {
    const line = formatStatLine({ nicked: true, username: 'Sneaky' }, DISPLAY);
    expect(line).toContain('[NICK]');
    expect(line).toContain('Sneaky');
    expect(line).not.toContain('FKDR');
  });

  it('shows the winstreak only when Hypixel exposes it', () => {
    expect(formatStatLine(stats('A', { winstreak: 7 }), DISPLAY)).toContain('WS §f7');
    expect(formatStatLine(stats('A', { winstreak: null }), DISPLAY)).not.toContain('WS');
  });

  it('renders a full breakdown for an explicit lookup', () => {
    const lines = formatDetailed(stats('A', { winstreak: null }));
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.join('\n')).toContain('hidden');
  });

  it('escalates colour with star and FKDR tiers', () => {
    expect(starColor(5)).not.toBe(starColor(950));
    expect(fkdrColor(0.5)).toBe('§a');
    expect(fkdrColor(12)).toBe('§4');
    expect(threatColor(90)).toBe('§4');
    expect(threatColor(1)).toBe('§a');
  });

  it('omits every field that is switched off', () => {
    const line = formatStatLine(
      stats('A', { winstreak: 5 }),
      fields({ stars: false, fkdr: false, wlr: false, beds: false, winstreak: false }),
    );
    expect(line).toBe('§fA');
  });

  it('shows fields that are switched on but off by default', () => {
    const line = formatStatLine(stats('A', { kills: 700, deaths: 350, kdr: 2 }), fields({ kdr: true }));
    expect(line).toContain('KDR §f2.00');
  });

  it('keeps a fixed field order regardless of the config key order', () => {
    const line = formatStatLine(stats('A'), fields({ kdr: true, finals: true }));
    expect(line.indexOf('FKDR')).toBeLessThan(line.indexOf('FK §f'));
    // '§7KDR', not 'KDR' — the latter also matches inside 'FKDR'.
    expect(line.indexOf('WLR')).toBeLessThan(line.indexOf('§7KDR'));
  });

  it('always keeps the username, even with every field off', () => {
    const allOff = Object.fromEntries(
      Object.keys(DISPLAY).map(key => [key, false]),
    ) as unknown as StatDisplayConfig;
    expect(formatStatLine(stats('OnlyMe'), allOff)).toContain('OnlyMe');
  });

  it('colours the name by team when given a nameColor, white by default', () => {
    expect(formatStatLine(stats('Alice'), DISPLAY)).toContain('§fAlice');
    expect(formatStatLine(stats('Alice'), DISPLAY, '§c')).toContain('§cAlice');
    expect(formatStatLine(stats('Alice'), DISPLAY, '§c')).not.toContain('§fAlice');
  });

  it('ignores the display config for a nick, which has nothing to show', () => {
    const line = formatStatLine({ nicked: true, username: 'N' }, fields({ kdr: true }));
    expect(line).not.toContain('KDR');
  });

  it('still prints everything in the detailed breakdown', () => {
    const text = formatDetailed(stats('A', { kdr: 2 })).join('\n');
    expect(text).toContain('KDR');
    expect(text).toContain('BBLR');
  });

  it('clamps star colours above the last prestige rung', () => {
    expect(() => starColor(5000)).not.toThrow();
    expect(starColor(5000)).toBe(starColor(900));
  });
});
