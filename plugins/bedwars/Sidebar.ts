import { stripColor } from '../_lib/ChatParser';

/** One BedWars team row from the Hypixel sidebar. */
export interface SidebarTeam {
  /** § code taken from the row's colour letter, or '' when the row has none. */
  color: string;
  /** The single-letter tag, e.g. "R" for Red. */
  letter: string;
  /** Team name as printed, e.g. "Red". Localised on non-English accounts. */
  name: string;
  /** True while the team still has its bed. */
  bed: boolean;
  /** False once the team is out (✗). */
  alive: boolean;
  /** Players left after the bed went, or null while the bed is still up. */
  playersAlive: number | null;
  /** True on the row marked "(You)". */
  isSelf: boolean;
}

// "R Red: ✓", "B Blue: 2", "G Green: ✗", with an optional "YOU" tail. The
// leading single letter is what keeps the other sidebar rows out: "Time Left:
// 09:59" and "Kills: 0" have no one-character first word.
const ROW = /^(\S) (.+?): *([✓✔]|[✗✘]|\d+)(.*)$/;
const COLOR = /§([0-9a-f])/i;
const SELF_MARKERS = /(^|\W)(you|du|tu|vous|tú|你)(\W|$)/i;

/**
 * Hypixel salts every sidebar line with a stray emoji so the board cannot be
 * read by string matching — "§cR §fRed§f: §a🐍§a§l✓§7 YOU". The junk is always
 * a symbol, never part of a team name or a status, so dropping everything that
 * is not a letter, a digit or basic punctuation leaves the real row behind.
 */
export function sanitize(line: string): string {
  return stripColor(line).replace(/[^\p{L}\p{N} :✓✔✗✘()_-]/gu, '').trim();
}

/**
 * Reads the team rows out of a BedWars sidebar. Every other line — title,
 * date, map, timers, blank spacers — has no colon-plus-status shape and is
 * dropped. Rows are returned in sidebar order.
 */
export function parseSidebarTeams(lines: string[]): SidebarTeam[] {
  const out: SidebarTeam[] = [];

  for (const raw of lines) {
    const match = ROW.exec(sanitize(raw));
    if (!match) continue;

    const [, letter, name, status, tail] = match;
    const color = COLOR.exec(raw);
    const count = /^\d+$/.test(status) ? Number(status) : null;
    const hasBed = status === '✓' || status === '✔';
    const eliminated = status === '✗' || status === '✘';

    out.push({
      color: color ? `§${color[1].toLowerCase()}` : '',
      letter,
      name: name.trim(),
      // A number means the bed is gone and that many players are still in.
      bed: hasBed,
      alive: !eliminated && count !== 0,
      playersAlive: count,
      isSelf: SELF_MARKERS.test(tail),
    });
  }

  return out;
}
