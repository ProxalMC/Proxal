import { BlacklistConfig } from './types';
import type { ChatComponent } from '../../src/sdk';
import { breadcrumb, footer, onOff, treeRow } from '../../src/sdk';

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  cacheTtlMs: [60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000],
  'alerts.delayMs': [0, 250, 500, 1000, 2000, 3000],
  'partyChat.delayMs': [250, 500, 1000, 1500, 2000],
};

const BOOLEANS = [
  'lobbyChat',
  'tabTags',
  'chatTags',
  'alerts.enabled',
  'alerts.sound',
  'partyChat.enabled',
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
  const command = `/proxal bl set ${field}`;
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
      clickEvent: cmd(`/proxal bl set ${field} toggle`),
      hoverEvent: hover('§eClick to toggle'),
    },
  ];
}

function keyRow(label: string, set: boolean, command: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 12)}` },
    {
      text: set ? '§a[set]' : '§c[not set]',
      clickEvent: suggest(command),
      hoverEvent: hover('§7Click to fill in the command, then paste your key'),
    },
  ];
}

export const SECTIONS = ['general', 'alerts', 'badges', 'party'] as const;
export type Section = typeof SECTIONS[number];

const SECTION_LABELS: Record<Section, string> = {
  general: 'General',
  alerts: 'Alerts',
  badges: 'Badges',
  party: 'Party chat',
};

const INDEX_COMMAND = '/proxal bl config';

/** Which screen a field lives on, so a click re-renders the screen it came from. */
export function sectionOf(field: string): Section {
  if (field.startsWith('alerts.') || field === 'lobbyChat') return 'alerts';
  if (['tabTags', 'chatTags'].includes(field)) return 'badges';
  if (field.startsWith('partyChat.')) return 'party';
  return 'general';
}

export function parseSection(raw: string | undefined): Section | null {
  const wanted = (raw ?? '').toLowerCase();
  return SECTIONS.find(s => s === wanted) ?? null;
}

export function renderIndex(cfg: BlacklistConfig): ChatComponent[] {
  const keys = `Urchin ${cfg.urchinApiKey ? '§a✔' : '§c✘'} §7Seraph ${cfg.seraphApiKey ? '§a✔' : '§c✘'}`;
  const summaries: Record<Section, string> = {
    general: `${keys}`,
    alerts: onOff(cfg.alerts.enabled),
    badges: `tab ${onOff(cfg.tabTags)} §7chat ${onOff(cfg.chatTags)}`,
    party: onOff(cfg.partyChat.enabled),
  };
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'Blacklist' }])];
  SECTIONS.forEach((section, index) => {
    out.push(...treeRow(index === SECTIONS.length - 1, SECTION_LABELS[section], summaries[section], `${INDEX_COMMAND} ${section}`));
  });
  out.push(...footer('/proxal'));
  return out;
}

export function renderSection(cfg: BlacklistConfig, section: Section): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([
    { label: 'Proxal', command: '/proxal' },
    { label: 'Blacklist', command: INDEX_COMMAND },
    { label: SECTION_LABELS[section] },
  ])];

  switch (section) {
    case 'general':
      out.push({ text: `\n§7${pad('Blacklist', 12)}` });
      out.push({ text: '[§aON§f]', clickEvent: cmd('/proxal bl off'), hoverEvent: hover('§eClick to switch the plugin off') });
      out.push(...keyRow('Urchin key', cfg.urchinApiKey.length > 0, '/proxal bl urchinkey '));
      out.push(...keyRow('Seraph key', cfg.seraphApiKey.length > 0, '/proxal bl seraphkey '));
      out.push({ text: '\n§8Either key alone works; both are merged into one alert.' });
      out.push(...stepper('Cache', formatMs(cfg.cacheTtlMs), 'cacheTtlMs'));
      break;

    case 'alerts':
      out.push(...toggleRow('Alerts', cfg.alerts.enabled, 'alerts.enabled'));
      out.push(...stepper('  Delay', formatMs(cfg.alerts.delayMs), 'alerts.delayMs'));
      out.push(...toggleRow('  Sound', cfg.alerts.sound, 'alerts.sound'));
      out.push(...toggleRow('Lobby chat', cfg.lobbyChat, 'lobbyChat'));
      out.push({ text: '\n§8Checks anyone who talks in a pre-game lobby, not just /who.' });
      break;

    case 'badges':
      out.push(...toggleRow('Tab badges', cfg.tabTags, 'tabTags'));
      out.push(...toggleRow('Chat badges', cfg.chatTags, 'chatTags'));
      out.push({ text: '\n§8BedWars stat and ranking lines get the badge behind the name.' });
      break;

    case 'party':
      out.push(...toggleRow('Party chat', cfg.partyChat.enabled, 'partyChat.enabled'));
      out.push(...stepper('  Delay', formatMs(cfg.partyChat.delayMs), 'partyChat.delayMs'));
      out.push({ text: '\n§8Forwards serious tags to §7/pc§8. Check one first: §7/proxal bl check <player>' });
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
  cfg: BlacklistConfig,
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
  container[leaf] = stepLadder(ladder, current, dir);
  return true;
}
