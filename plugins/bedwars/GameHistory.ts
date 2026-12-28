/**
 * The games the player has finished. Hypixel's API only knows totals, so each
 * game is put together from what chat and the sidebar say while it runs.
 */
import type { Database } from 'better-sqlite3';
import type { TeamState } from '../../src/types/state';
import { mentionsName, parseTeamEliminated, stripColor } from '../_lib/ChatParser';
import { parseSidebarTeams, sanitize } from './Sidebar';

/** One game. Null is what could not be found out. */
export interface GameRecord {
  id: number | null;
  started: number | null;
  ended: number;
  /** As in the sidebar, "m69CW". Tells whether a game joined halfway is one that was left before. */
  server: string | null;
  result: 'won' | 'lost' | 'left' | null;
  mode: string | null;
  map: string | null;
  kills: number | null;
  finals: number | null;
  beds: number | null;
  /** Without the final one. */
  deaths: number | null;
  finalDeath: boolean;
  finalKiller: string | null;
  /** The team that won. */
  winner: string | null;
}

export class GameHistory {
  constructor(private db: Database) {
    db.exec('CREATE TABLE IF NOT EXISTS games (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  }

  /** Newest first. */
  latest(count: number): GameRecord[] {
    const rows = this.db.prepare('SELECT id, data FROM games ORDER BY id DESC LIMIT ?').all(count) as Array<{ id: number; data: string }>;
    return rows.map(({ id, data }) => ({ ...JSON.parse(data) as GameRecord, id }));
  }

  /** Replaces the game with the same id. */
  save({ id, ...game }: GameRecord): void {
    this.db.prepare('INSERT OR REPLACE INTO games (id, data) VALUES (?, ?)').run(id, JSON.stringify(game));
  }
}

const MODES: Record<string, string> = { EIGHT_ONE: 'Solo', EIGHT_TWO: 'Doubles', FOUR_THREE: '3v3v3v3', FOUR_FOUR: '4v4v4v4', TWO_FOUR: '4v4' };

/** A mode of /locraw as the game calls it: BEDWARS_EIGHT_TWO_RUSH is "Doubles Rush". */
export function modeName(mode: string): string {
  const [, size, rest] = /^BEDWARS_(?:([A-Z]+_(?:ONE|TWO|THREE|FOUR))(?:_|$))?(.*)$/.exec(mode) ?? [undefined, undefined, mode];
  const words = (rest ?? '').split('_').filter(Boolean).map(word => word[0] + word.slice(1).toLowerCase());
  return [size && (MODES[size] ?? size), ...words].filter(Boolean).join(' ');
}

/** No game lasts longer, and Hypixel uses the names of its servers again. */
const REJOIN_MS = 60 * 60_000;
/** Whatever killed them, the line opens with the victim: "Notch was Herobrine's final #12. FINAL KILL!" */
const DEATH = /^(\w{1,16}) ([^!]+)\.( FINAL KILL!)?$/;
/** Above the best killers: "Red - [MVP+] Notch, Herobrine". */
const WINNER = /^([\p{L} ]+) - (.+)$/u;
const SERVER = /^\d{6} +(\w+)/;

export interface RecorderDeps {
  getSelfName(): string;
  getTeams(): Map<string, TeamState>;
  getSidebarLines?(): string[];
  getSidebarTitle?(): string | undefined;
  /** The game that was saved last. */
  last(): GameRecord | undefined;
  save(game: GameRecord): void;
}

interface RunningGame {
  self: string;
  started: number;
  /** Joined halfway, so what happened before is only known from `before`. */
  late: boolean;
  before: GameRecord | null;
  server: string | null;
  ownTeam: string | null;
  teamsOut: Set<string>;
  /** Everybody the scoreboard had, by lowercased name. */
  players: Map<string, string>;
  kills: number;
  finals: number;
  beds: number;
  deaths: number;
  finalDeath: boolean;
  finalKiller: string | null;
  winner: { team: string; names: string } | null;
}

/** Follows the running game. The engine says when one starts and ends. */
export class GameRecorder {
  private game: RunningGame | null = null;
  private mode: string | null = null;
  private map: string | null = null;

  constructor(private deps: RecorderDeps) {}

  begin(late: boolean): void {
    // Bed Wars Duels have the same banner, but belong to another game.
    const title = stripColor(this.deps.getSidebarTitle?.() ?? '').trim();
    if (title !== '' && !/bed ?wars/i.test(title)) return;
    this.game = {
      self: this.deps.getSelfName(), started: Date.now(), late, before: null, server: null, ownTeam: null, teamsOut: new Set(), players: new Map(),
      kills: 0, finals: 0, beds: 0, deaths: 0, finalDeath: false, finalKiller: null, winner: null,
    };
  }

  /** What /locraw said about this server. */
  locraw(mode: string | null, map: string | null): void {
    this.mode = mode && modeName(mode);
    this.map = map;
  }

  forgetQueue(): void {
    this.mode = this.map = null;
  }

  /** Once a second, for what only the scoreboard knows. */
  beat(queued: boolean): void {
    const lines = (this.deps.getSidebarLines?.() ?? []);
    if (queued) {
      for (const line of lines.map(sanitize)) {
        const [, what, value] = /^(Map|Mode): *(.+)$/.exec(line) ?? [];
        if (what === 'Map') this.map ??= value!;
        if (what === 'Mode') this.mode ??= value!;
      }
    }
    const { game } = this;
    if (!game) return;
    game.server ??= lines.map(line => SERVER.exec(sanitize(line))?.[1]).find(Boolean) ?? null;
    const own = parseSidebarTeams(lines).find(team => team.isSelf);
    if (own) {
      game.ownTeam = own.name.toLowerCase();
      if (!own.alive) game.teamsOut.add(game.ownTeam);
    }
    for (const team of this.deps.getTeams().values()) for (const name of team.members) game.players.set(name.toLowerCase(), name);

    if (!game.late || game.before || !game.server) return;
    const last = this.deps.last();
    if (last?.result === 'left' && last.server === game.server && game.started - last.ended < REJOIN_MS) game.before = last;
  }

  line(message: string): void {
    const { game } = this;
    if (!game) return;
    for (const line of message.split('\n').map(part => part.trim())) {
      const winner = WINNER.exec(line);
      if (winner) game.winner = { team: winner[1]!, names: winner[2]! };

      const out = parseTeamEliminated(line);
      if (out) game.teamsOut.add(out.toLowerCase());

      if (/^BED DESTRUCTION > (?!Your Bed)/.test(line) && mentionsName(line, game.self)) game.beds++;

      const [, victim, how, final] = DEATH.exec(line) ?? [];
      if (!victim || !how) continue;
      if (victim.toLowerCase() !== game.self.toLowerCase()) {
        // "Contents of Notch's Ender Chest have been dropped into their fountain." is no kill.
        const isPlayer = game.players.size === 0 || game.players.has(victim.toLowerCase());
        if (isPlayer && mentionsName(how, game.self)) game[final ? 'finals' : 'kills']++;
      } else if (final) {
        game.finalDeath = true;
        game.finalKiller = how.split(/\W+/).map(word => game.players.get(word.toLowerCase())).find(Boolean) ?? null;
      } else if (!/^(dis|re)connected$/.test(how)) {
        game.deaths++;
      }
    }
  }

  /** `ended` is false when the player left a game that goes on. Saves nothing without a game. */
  finish(ended: boolean, keep: boolean): void {
    const { game } = this;
    this.game = null;
    if (!game || !keep) return;
    const { before, late, self, ownTeam, finalDeath, finalKiller, server } = game;
    // The banner has no other line like it, but one from the middle of the game may look the same.
    const winner = ended ? game.winner : null;
    const counted = game.kills + game.finals + game.beds + game.deaths > 0 || finalDeath;
    // Chat calls a nicked player by the nick, so nothing in it could be counted.
    const nicked = !counted && game.players.size > 0 && !game.players.has(self.toLowerCase());
    const count = (what: 'kills' | 'finals' | 'beds' | 'deaths'): number | null => {
      if (nicked || (late && !before)) return null;
      if (!before) return game[what];
      return before[what] === null ? null : before[what] + game[what];
    };

    let result: GameRecord['result'] = ended ? null : 'left';
    if (winner) {
      if (mentionsName(winner.names, self) || winner.team.toLowerCase() === ownTeam) result = 'won';
      else if (ownTeam || !nicked) result = 'lost';
    } else if (ownTeam && game.teamsOut.has(ownTeam)) result = 'lost';

    this.deps.save({
      id: before?.id ?? null,
      started: before ? before.started : late ? null : game.started,
      ended: Date.now(),
      server, result,
      mode: before?.mode ?? this.mode,
      map: before?.map ?? this.map,
      kills: count('kills'), finals: count('finals'), beds: count('beds'), deaths: count('deaths'),
      finalDeath, finalKiller,
      winner: winner?.team ?? null,
    });
  }
}
