/** Weights are relative; rankTeams normalises them, so they need not sum to 1. */
export interface ThreatWeights {
  fkdr: number;
  stars: number;
  wlr: number;
}

export interface TeamRankingConfig {
  enabled: boolean;
  maxTeams: number;
  showOwnTeam: boolean;
  weights: ThreatWeights;
}

/**
 * Which stats appear on a one-line summary. The username is always shown.
 * Order on screen is fixed (see STAT_FIELD_ORDER), only membership is configurable.
 */
export interface StatDisplayConfig {
  stars: boolean;
  fkdr: boolean;
  finals: boolean;
  wlr: boolean;
  wins: boolean;
  bblr: boolean;
  beds: boolean;
  kdr: boolean;
  winstreak: boolean;
}

/** What other plugins get from this one. */
export interface BedwarsService {
  /** Whether a game runs in which stats and tags may be shown without being asked for. */
  showsGame(): boolean;
  isQueued(): boolean;
  /** Resolves once every lookup started so far has settled. */
  idle(): Promise<void>;
  /** Prints the detailed stats of a player. */
  showStats(username: string): Promise<void>;
  /** What Hypixel's API says about an account, asked with the player's key. Null when it has never seen it. */
  hypixelPlayer(uuid: string): Promise<Record<string, unknown> | null>;
}

export interface BedwarsConfig {
  hypixelApiKey: string;
  cacheTtlMs: number;
  /** Run /who automatically when a game starts. */
  autoWho: boolean;
  /** Wait this long after the start banner before sending /who. */
  autoWhoDelayMs: number;
  /** Print stats for anyone who talks in a pre-game lobby. */
  lobbyStats: boolean;
  /** Print stats for anyone who says your name in chat. */
  mentionStats: boolean;
  /** Show the same stat line on tab list entries. */
  tabStats: boolean;
  /** Keep the strongest enemy team still alive on the action bar. */
  bestTeamActionbar: boolean;
  /**
   * Switch every BedWars feature off for the rest of a game once it is
   * recognised as a private one — no auto-/who, no stats, no tab overrides,
   * no action bar. Explicit commands (`/proxal bw stats`, `/proxal bw who`) still
   * work: those were asked for.
   */
  disableInPrivateGames: boolean;
  /**
   * Extra substrings that mark a private game, added to the built-in list.
   * Matched case-insensitively on the colour-stripped line. See PrivateGame.
   */
  privateGameMarkers: string[];
  /** Log every raw chat line this module sees, plus its routing outcome. */
  debugChat: boolean;
  display: StatDisplayConfig;
  teamRanking: TeamRankingConfig;
}

/** A player Hypixel knows about. Ratios are pre-computed so formatters stay dumb. */
export interface BedwarsStats {
  nicked: false;
  uuid: string;
  username: string;
  stars: number;
  finalKills: number;
  finalDeaths: number;
  fkdr: number;
  wins: number;
  losses: number;
  wlr: number;
  bedsBroken: number;
  bedsLost: number;
  bblr: number;
  kills: number;
  deaths: number;
  kdr: number;
  /** Hypixel stops sending this once a streak ends, so it is often absent. */
  winstreak: number | null;
}

/** Name that resolves to no Mojang profile or no Hypixel player — a nick, or an API miss. */
export interface NickedStats {
  nicked: true;
  username: string;
}

export type PlayerStats = BedwarsStats | NickedStats;

/** One enemy on the dashboard. The stats are §-coded text, or null where nothing is known. */
export interface GamePlayer {
  name: string;
  nicked: boolean;
  stars: string | null;
  fkdr: string | null;
  wlr: string | null;
  threat: string | null;
  /** Blacklist badge run, or ''. */
  badges: string;
}

/** One enemy team on the dashboard, with the players it has left. */
export interface GameTeam {
  name: string;
  /** § code. */
  color: string;
  /** 0-100, or null while nothing is known about any of its players. */
  threat: number | null;
  threatColor: string;
  players: GamePlayer[];
}

export type HypixelErrorKind =
  | 'no-key'
  | 'bad-key'
  | 'rate-limited'
  | 'not-found'
  | 'network';
