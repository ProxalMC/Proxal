import { breadcrumb, footer, onOff, treeRow } from '../../src/sdk';
import type { ChatComponent } from '../../src/sdk';
import type { PartyConfig } from './types';

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  'counter.delayMs': [50, 100, 150, 200, 250, 300, 350, 400],
};

const BOOLEANS = [
  'enabled',
  'counter.enabled',
  'counter.announceJoins',
  'counter.announceLeaves',
  'inviteStats',
  'acceptCommand',
];

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function stepper(label: string, display: string, field: string): ChatComponent[] {
  const command = `/proxal party set ${field}`;
  return [
    { text: `\n§7${pad(label, 14)}` },
    { text: '§c[-]', clickEvent: cmd(`${command} down`), hoverEvent: hover(`§cLower ${label}`) },
    { text: ` §f${pad(display, 8)}` },
    { text: '§a[+]', clickEvent: cmd(`${command} up`), hoverEvent: hover(`§aRaise ${label}`) },
  ];
}

function toggleRow(label: string, value: boolean, field: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 14)}` },
    {
      text: `[${value ? '§aON§f' : '§cOFF§f'}]`,
      clickEvent: cmd(`/proxal party set ${field} toggle`),
      hoverEvent: hover('§eClick to toggle'),
    },
  ];
}

export const SECTIONS = ['general', 'counter'] as const;
export type Section = typeof SECTIONS[number];

const SECTION_LABELS: Record<Section, string> = {
  general: 'Sync & invites',
  counter: 'Counter',
};

const INDEX_COMMAND = '/proxal party config';

/** Which screen a field lives on, so a click re-renders the screen it came from. */
export function sectionOf(field: string): Section {
  return field.startsWith('counter.') ? 'counter' : 'general';
}

export function parseSection(raw: string | undefined): Section | null {
  const wanted = (raw ?? '').toLowerCase();
  return SECTIONS.find(s => s === wanted) ?? null;
}

export function renderIndex(cfg: PartyConfig): ChatComponent[] {
  const summaries: Record<Section, string> = {
    general: `sync ${onOff(cfg.enabled)} §7stats ${onOff(cfg.inviteStats)}`,
    counter: onOff(cfg.counter.enabled),
  };
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'Party' }])];
  SECTIONS.forEach((section, index) => {
    out.push(...treeRow(index === SECTIONS.length - 1, SECTION_LABELS[section], summaries[section], `${INDEX_COMMAND} ${section}`));
  });
  out.push(...footer('/proxal'));
  return out;
}

export function renderSection(cfg: PartyConfig, section: Section): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([
    { label: 'Proxal', command: '/proxal' },
    { label: 'Party', command: INDEX_COMMAND },
    { label: SECTION_LABELS[section] },
  ])];

  switch (section) {
    case 'general':
      out.push(...toggleRow('Party', cfg.enabled, 'enabled'));
      out.push({ text: '\n§8Switches you to §7/chat p§8 on joining a party, back to §7/chat a§8 on leaving.' });
      out.push(...toggleRow('Invite stats', cfg.inviteStats, 'inviteStats'));
      out.push({ text: '\n§8Prints the inviter\'s BedWars stats when somebody parties you.' });
      out.push(...toggleRow('/accept', cfg.acceptCommand, 'acceptCommand'));
      out.push({ text: '\n§8§7/accept§8 takes the last invite; §7/accept <player>§8 picks one.' });
      break;

    case 'counter':
      out.push(...toggleRow('Counter', cfg.counter.enabled, 'counter.enabled'));
      out.push(...toggleRow('  Joins', cfg.counter.announceJoins, 'counter.announceJoins'));
      out.push(...toggleRow('  Leaves', cfg.counter.announceLeaves, 'counter.announceLeaves'));
      out.push(...stepper('  Delay', `${cfg.counter.delayMs}ms`, 'counter.delayMs'));
      out.push({ text: '\n§8Announces when a group the size of one team enters or leaves the lobby.' });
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
  cfg: PartyConfig,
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
