import { breadcrumb, footer, onOff, treeRow } from '../../src/sdk';
import type { ChatComponent } from '../../src/sdk';
import type { SpotifyConfig } from './types';

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  refreshMs: [5000, 10_000, 15_000, 30_000, 60_000],
};

/**
 * Fields that cycle through a fixed list of strings. `up` walks forwards and
 * `down` backwards, both wrapping, so a short list needs no end stops.
 */
const CHOICES: Record<string, string[]> = {
  'actionbar.layout': ['song-artist', 'artist-song', 'song-only', 'artist-only'],
  'actionbar.separator': ['-', '/', '|', '~', '•'],
  'actionbar.prefix': ['', 'SPOTIFY', 'MUSIC', 'NOW PLAYING'],
  'actionbar.idleText': ['', 'Nothing playing', 'Not listening', 'Idle'],
  'announce.prefix': ['', 'Now playing', 'Playing', 'Song'],
  'announce.stoppedText': ['', 'Playback stopped', 'Stopped', 'No music'],
};

const COLORS = ['§f', '§7', '§8', '§a', '§b', '§e', '§6', '§c', '§d'];

const COLOR_NAMES: Record<string, string> = {
  '§f': 'White', '§7': 'Gray', '§8': 'Dark Gray', '§a': 'Green', '§b': 'Aqua',
  '§e': 'Yellow', '§6': 'Gold', '§c': 'Red', '§d': 'Pink',
};

const COLOR_FIELDS = ['prefix', 'song', 'artist', 'album', 'separator', 'idle'];

const BOOLEANS = [
  'actionbar.enabled',
  'actionbar.album',
  'actionbar.whenIdle',
  'announce.enabled',
  'announce.onlyOnChange',
  'announce.onStopped',
  'partySong',
];

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function suggest(value: string): { action: string; value: string } {
  return { action: 'suggest_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function toggleRow(label: string, value: boolean, field: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 13)}` },
    {
      text: `[${value ? '§aON§f' : '§cOFF§f'}]`,
      clickEvent: cmd(`/proxal sp set ${field} toggle`),
      hoverEvent: hover('§eClick to toggle'),
    },
  ];
}

/** A field that walks a fixed list: `[<] value [>]`. */
function cycler(label: string, display: string, field: string): ChatComponent[] {
  const command = `/proxal sp set ${field}`;
  return [
    { text: `\n§7${pad(label, 13)}` },
    { text: '§c[<]', clickEvent: cmd(`${command} down`), hoverEvent: hover(`§7Previous ${label}`) },
    { text: ` §f${pad(display, 14)}` },
    { text: '§a[>]', clickEvent: cmd(`${command} up`), hoverEvent: hover(`§7Next ${label}`) },
  ];
}

function colorRow(label: string, value: string, field: string): ChatComponent[] {
  const name = COLOR_NAMES[value] ?? value;
  return cycler(label, `${value}${name}`, `colors.${field}`);
}

function show(value: string): string {
  return value === '' ? '§8none' : value;
}

export const SECTIONS = ['general', 'actionbar', 'announce', 'colors'] as const;
export type Section = typeof SECTIONS[number];

const SECTION_LABELS: Record<Section, string> = {
  general: 'General',
  actionbar: 'Action bar',
  announce: 'Announce',
  colors: 'Colours',
};

const INDEX_COMMAND = '/proxal sp config';

/** Which screen a field lives on, so a click re-renders the screen it came from. */
export function sectionOf(field: string): Section {
  if (field.startsWith('actionbar.')) return 'actionbar';
  if (field.startsWith('announce.') || field === 'partySong') return 'announce';
  if (field.startsWith('colors.')) return 'colors';
  return 'general';
}

export function parseSection(raw: string | undefined): Section | null {
  const wanted = (raw ?? '').toLowerCase();
  return SECTIONS.find(s => s === wanted) ?? null;
}

export function renderIndex(cfg: SpotifyConfig): ChatComponent[] {
  const summaries: Record<Section, string> = {
    general: cfg.userId ? 'user set' : '§cno user',
    actionbar: `${onOff(cfg.actionbar.enabled)} §8· §7${cfg.actionbar.layout}`,
    announce: `${onOff(cfg.announce.enabled)} §8· §7!song ${onOff(cfg.partySong)}`,
    colors: `${cfg.colors.song}song ${cfg.colors.artist}artist`,
  };
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'Spotify' }])];
  SECTIONS.forEach((section, index) => {
    out.push(...treeRow(index === SECTIONS.length - 1, SECTION_LABELS[section], summaries[section], `${INDEX_COMMAND} ${section}`));
  });
  out.push(...footer('/proxal'));
  return out;
}

export function renderSection(cfg: SpotifyConfig, section: Section): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([
    { label: 'Proxal', command: '/proxal' },
    { label: 'Spotify', command: INDEX_COMMAND },
    { label: SECTION_LABELS[section] },
  ])];

  switch (section) {
    case 'general':
      out.push({ text: `\n§7${pad('Spotify', 13)}` });
      out.push({ text: '[§aON§f]', clickEvent: cmd('/proxal sp off'), hoverEvent: hover('§eClick to switch the plugin off') });
      out.push({ text: '\n§7User ID      ' });
      out.push({
        text: cfg.userId ? `§a[${cfg.userId}]` : '§c[not set]',
        clickEvent: suggest('/proxal sp user '),
        hoverEvent: hover('§7Click to fill in the command, then paste your Discord user ID'),
      });
      out.push(...cycler('Refresh', `${Math.round(cfg.refreshMs / 1000)}s`, 'refreshMs'));
      out.push({ text: '\n§8Your Discord account has to be in §7discord.gg/lanyard§8 to be readable.' });
      break;

    case 'actionbar':
      out.push(...toggleRow('Action bar', cfg.actionbar.enabled, 'actionbar.enabled'));
      out.push(...cycler('  Layout', cfg.actionbar.layout, 'actionbar.layout'));
      out.push(...cycler('  Separator', cfg.actionbar.separator, 'actionbar.separator'));
      out.push(...cycler('  Prefix', show(cfg.actionbar.prefix), 'actionbar.prefix'));
      out.push(...toggleRow('  Album', cfg.actionbar.album, 'actionbar.album'));
      out.push(...toggleRow('  When idle', cfg.actionbar.whenIdle, 'actionbar.whenIdle'));
      out.push(...cycler('  Idle text', show(cfg.actionbar.idleText), 'actionbar.idleText'));
      out.push({ text: '\n§8Sits behind the BedWars best-team line on the same bar.' });
      break;

    case 'announce':
      out.push(...toggleRow('Announce', cfg.announce.enabled, 'announce.enabled'));
      out.push(...toggleRow('  On change', cfg.announce.onlyOnChange, 'announce.onlyOnChange'));
      out.push(...toggleRow('  On stop', cfg.announce.onStopped, 'announce.onStopped'));
      out.push(...cycler('  Prefix', show(cfg.announce.prefix), 'announce.prefix'));
      out.push(...cycler('  Stopped', show(cfg.announce.stoppedText), 'announce.stoppedText'));
      out.push({ text: '\n§8Prints the track in your own chat — nobody else sees it.' });
      out.push(...toggleRow('Party !song', cfg.partySong, 'partySong'));
      out.push({ text: '\n§8Answers §7!song§8 in party chat with what you are listening to.' });
      break;

    case 'colors':
      out.push(...colorRow('Prefix', cfg.colors.prefix, 'prefix'));
      out.push(...colorRow('Song', cfg.colors.song, 'song'));
      out.push(...colorRow('Artist', cfg.colors.artist, 'artist'));
      out.push(...colorRow('Album', cfg.colors.album, 'album'));
      out.push(...colorRow('Separator', cfg.colors.separator, 'separator'));
      out.push(...colorRow('Idle', cfg.colors.idle, 'idle'));
      break;
  }

  out.push(...footer(INDEX_COMMAND));
  return out;
}

function stepLadder(ladder: number[], current: number, dir: 'up' | 'down'): number {
  const index = ladder.indexOf(current);
  if (index !== -1) {
    const next = dir === 'up' ? index + 1 : index - 1;
    return ladder[Math.min(ladder.length - 1, Math.max(0, next))];
  }
  // Hand-edited value that is not on the ladder: snap to the neighbouring rung.
  if (dir === 'up') {
    return ladder.find(v => v > current) ?? ladder[ladder.length - 1];
  }
  return [...ladder].reverse().find(v => v < current) ?? ladder[0];
}

/** Wraps, so both ends of a short list are one click apart. */
function stepChoices(choices: string[], current: string, dir: 'up' | 'down'): string {
  const index = choices.indexOf(current);
  // A hand-edited value is off the list; the first click adopts the list again.
  if (index === -1) return choices[0];
  const next = dir === 'up' ? index + 1 : index - 1 + choices.length;
  return choices[next % choices.length];
}

function readNested(target: Record<string, unknown>, path: string[]): Record<string, unknown> | null {
  let node: Record<string, unknown> = target;
  for (const key of path) {
    const next = node[key];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) return null;
    node = next as Record<string, unknown>;
  }
  return node;
}

/** Applies one click. Returns false for unknown fields so the caller can complain. */
export function applyStep(
  cfg: SpotifyConfig,
  field: string,
  dir: 'up' | 'down' | 'toggle',
): boolean {
  const isColor = field.startsWith('colors.') && COLOR_FIELDS.includes(field.slice(7));
  const choices = isColor ? COLORS : CHOICES[field];
  const ladder = LADDERS[field];
  const isBoolean = BOOLEANS.includes(field);
  if (!isBoolean && !ladder && !choices) return false;

  const segments = field.split('.');
  const leaf = segments[segments.length - 1];
  const container = readNested(cfg as unknown as Record<string, unknown>, segments.slice(0, -1));
  if (!container) return false;

  if (isBoolean) {
    if (dir !== 'toggle') return false;
    container[leaf] = !container[leaf];
    return true;
  }

  if (dir === 'toggle') return false;

  if (choices) {
    const current = typeof container[leaf] === 'string' ? (container[leaf] as string) : '';
    container[leaf] = stepChoices(choices, current, dir);
    return true;
  }

  const current = typeof container[leaf] === 'number' ? (container[leaf] as number) : ladder[0];
  container[leaf] = stepLadder(ladder, current, dir);
  return true;
}
