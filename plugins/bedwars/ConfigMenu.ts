import { BedwarsConfig } from './types';
import type { ChatComponent } from '../../src/sdk';
import { STAT_FIELD_ORDER } from './StatsFormatter';
import { breadcrumb, footer, onOff, treeRow } from '../../src/sdk';

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  cacheTtlMs: [60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000],
  autoWhoDelayMs: [0, 250, 500, 1000, 2000, 3000, 5000],
  'teamRanking.maxTeams': [1, 2, 3, 4, 6, 8, 16],
  'teamRanking.weights.fkdr': [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
  'teamRanking.weights.stars': [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
  'teamRanking.weights.wlr': [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1],
};

const BOOLEANS = [
  'autoWho',
  'lobbyStats',
  'mentionStats',
  'tabStats',
  'bestTeamActionbar',
  'disableInPrivateGames',
  'debugChat',
  'teamRanking.enabled',
  'teamRanking.showOwnTeam',
  ...STAT_FIELD_ORDER.map(field => `display.${field.key}`),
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

function formatMs(ms: number): string {
  if (ms === 0) return 'instant';
  if (ms % 60_000 === 0) return `${ms / 60_000}min`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

function stepper(label: string, display: string, field: string): ChatComponent[] {
  const command = `/proxal bw set ${field}`;
  return [
    { text: `\n§7${pad(label, 12)}` },
    { text: '§c[-]', clickEvent: cmd(`${command} down`), hoverEvent: hover(`§cLower ${label}`) },
    { text: ` §f${pad(display, 8)}` },
    { text: '§a[+]', clickEvent: cmd(`${command} up`), hoverEvent: hover(`§aRaise ${label}`) },
  ];
}

function toggleRow(label: string, value: boolean, field: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 12)}` },
    {
      text: `[${value ? '§aON§f' : '§cOFF§f'}]`,
      clickEvent: cmd(`/proxal bw set ${field} toggle`),
      hoverEvent: hover('§eClick to toggle'),
    },
  ];
}

export const SECTIONS = ['general', 'game', 'stats', 'ranking'] as const;
export type Section = typeof SECTIONS[number];

const SECTION_LABELS: Record<Section, string> = {
  general: 'General',
  game: 'In game',
  stats: 'Shown stats',
  ranking: 'Team ranking',
};

const INDEX_COMMAND = '/proxal bw config';

/** Which screen a field lives on, so a click re-renders the screen it came from. */
export function sectionOf(field: string): Section {
  if (field.startsWith('display.')) return 'stats';
  if (field.startsWith('teamRanking.')) return 'ranking';
  if (['autoWho', 'autoWhoDelayMs', 'lobbyStats', 'mentionStats', 'tabStats', 'bestTeamActionbar'].includes(field)) return 'game';
  return 'general';
}

export function parseSection(raw: string | undefined): Section | null {
  const wanted = (raw ?? '').toLowerCase();
  return SECTIONS.find(s => s === wanted) ?? null;
}

/** `/proxal bw config` without a section: the branches, each with a one-line summary. */
export function renderIndex(cfg: BedwarsConfig): ChatComponent[] {
  const shown = STAT_FIELD_ORDER.filter(f => cfg.display[f.key]).length;
  const summaries: Record<Section, string> = {
    general: `key ${cfg.hypixelApiKey ? '§aset' : '§cmissing'}`,
    game: `auto /who ${onOff(cfg.autoWho)}`,
    stats: `${shown}/${STAT_FIELD_ORDER.length} shown`,
    ranking: onOff(cfg.teamRanking.enabled),
  };
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'BedWars' }])];
  SECTIONS.forEach((section, index) => {
    out.push(...treeRow(index === SECTIONS.length - 1, SECTION_LABELS[section], summaries[section], `${INDEX_COMMAND} ${section}`));
  });
  out.push(...footer('/proxal'));
  return out;
}

export function renderSection(cfg: BedwarsConfig, section: Section): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([
    { label: 'Proxal', command: '/proxal' },
    { label: 'BedWars', command: INDEX_COMMAND },
    { label: SECTION_LABELS[section] },
  ])];

  switch (section) {
    case 'general':
      out.push({ text: `\n§7${pad('BedWars', 12)}` });
      out.push({ text: '[§aON§f]', clickEvent: cmd('/proxal bw off'), hoverEvent: hover('§eClick to switch the plugin off') });
      out.push({ text: '\n§7API key    ' });
      out.push({
        text: cfg.hypixelApiKey ? '§a[set]' : '§c[not set]',
        clickEvent: suggest('/proxal bw setkey '),
        hoverEvent: hover('§7Click to fill in the command, then paste your key'),
      });
      out.push(...stepper('Cache', formatMs(cfg.cacheTtlMs), 'cacheTtlMs'));
      out.push({ text: '\n§8Longer cache means fewer API calls and staler stats.' });
      out.push(...toggleRow('No privates', cfg.disableInPrivateGames, 'disableInPrivateGames'));
      out.push({ text: '\n§8Everything stays off in private games. §7/proxal bw private' });
      out.push(...toggleRow('Debug log', cfg.debugChat, 'debugChat'));
      break;

    case 'game':
      out.push(...toggleRow('Auto /who', cfg.autoWho, 'autoWho'));
      out.push(...stepper('  Delay', formatMs(cfg.autoWhoDelayMs), 'autoWhoDelayMs'));
      out.push(...toggleRow('Lobby stats', cfg.lobbyStats, 'lobbyStats'));
      out.push(...toggleRow('Mentions', cfg.mentionStats, 'mentionStats'));
      out.push(...toggleRow('Tab list', cfg.tabStats, 'tabStats'));
      out.push(...toggleRow('Best team', cfg.bestTeamActionbar, 'bestTeamActionbar'));
      out.push({ text: '\n§8Keeps the strongest enemy team still alive on the action bar.' });
      break;

    case 'stats':
      // Nine fields would be nine rows, so they share two lines of inline chips instead.
      out.push({ text: '\n§7Click a chip to show or hide it' });
      STAT_FIELD_ORDER.forEach((field, index) => {
        if (index % 5 === 0) out.push({ text: '\n  ' });
        const on = cfg.display[field.key];
        out.push({
          text: `${on ? '§a' : '§8'}[${field.label}] `,
          clickEvent: cmd(`/proxal bw set display.${field.key} toggle`),
          hoverEvent: hover(on ? `§cHide ${field.label}` : `§aShow ${field.label}`),
        });
      });
      out.push({ text: '\n§8The name is always shown. Full stats: §7/proxal bw stats <player>' });
      break;

    case 'ranking':
      out.push(...toggleRow('Ranking', cfg.teamRanking.enabled, 'teamRanking.enabled'));
      out.push(...stepper('Max teams', String(cfg.teamRanking.maxTeams), 'teamRanking.maxTeams'));
      out.push(...toggleRow('Own team', cfg.teamRanking.showOwnTeam, 'teamRanking.showOwnTeam'));
      out.push({ text: '\n§7Threat weights' });
      out.push(...stepper('  FKDR', cfg.teamRanking.weights.fkdr.toFixed(1), 'teamRanking.weights.fkdr'));
      out.push(...stepper('  Stars', cfg.teamRanking.weights.stars.toFixed(1), 'teamRanking.weights.stars'));
      out.push(...stepper('  WLR', cfg.teamRanking.weights.wlr.toFixed(1), 'teamRanking.weights.wlr'));
      out.push({ text: '\n§8Weights are relative — they need not add up to 1.' });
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
  cfg: BedwarsConfig,
  field: string,
  dir: 'up' | 'down' | 'toggle',
): boolean {
  const ladder = LADDERS[field];
  const isBoolean = BOOLEANS.includes(field);
  if (!isBoolean && !ladder) return false;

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
  const current = typeof container[leaf] === 'number' ? (container[leaf] as number) : ladder[0];
  // Weight ladders are tenths; rounding keeps them free of float noise.
  container[leaf] = Math.round(stepLadder(ladder, current, dir) * 10) / 10;
  return true;
}
