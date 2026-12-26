import { breadcrumb, footer } from '../../src/sdk';
import type { ChatComponent } from '../../src/sdk';
import type { NameHistoryConfig } from './types';

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  historyAmount: [1, 3, 5, 10, 20, 50],
};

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

export function renderMenu(cfg: NameHistoryConfig): ChatComponent[] {
  const out: ChatComponent[] = [...breadcrumb([{ label: 'Proxal', command: '/proxal' }, { label: 'Name history' }])];

  out.push({ text: `\n§7${pad('Lookups', 12)}` });
  out.push({
    text: '[§aON§f]',
    clickEvent: cmd('/proxal nh off'),
    hoverEvent: hover('§eClick to switch the plugin off'),
  });

  out.push({ text: `\n§7${pad('Names', 12)}` });
  out.push({ text: '§c[-]', clickEvent: cmd('/proxal nh set historyAmount down'), hoverEvent: hover('§cFewer names') });
  out.push({ text: ` §f${pad(String(cfg.historyAmount), 8)}` });
  out.push({ text: '§a[+]', clickEvent: cmd('/proxal nh set historyAmount up'), hoverEvent: hover('§aMore names') });
  out.push({ text: '\n§8How many past names one lookup prints, counting the original.' });

  out.push({ text: '\n' });
  out.push({
    text: '\n§e[Look someone up]',
    clickEvent: suggest('/proxal nh '),
    hoverEvent: hover('§7Fills in §f/proxal nh <player>'),
  });

  out.push(...footer('/proxal'));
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

/** Applies one click. Returns false for unknown fields so the caller can complain. */
export function applyStep(
  cfg: NameHistoryConfig,
  field: string,
  dir: 'up' | 'down' | 'toggle',
): boolean {
  const target = cfg as unknown as Record<string, unknown>;
  const ladder = LADDERS[field];
  if (!ladder || dir === 'toggle') return false;
  const current = typeof target[field] === 'number' ? (target[field] as number) : ladder[0];
  target[field] = stepLadder(ladder, current, dir);
  return true;
}
