import { breadcrumb, footer } from '../../src/sdk';
import type { ChatComponent } from '../../src/sdk';
import type { AnticheatConfig, CheckConfig } from './types';

export const CHECKS_PER_PAGE = 8;

/** Preset rungs each numeric field steps through, so one click always lands on a sane value. */
const LADDERS: Record<string, number[]> = {
  vl: [3, 5, 7, 10, 15, 20, 25, 30, 40, 50],
  cooldownMs: [0, 500, 1000, 2000, 3000, 5000],
  alertBuffer: [1, 2, 5, 10, 20, 30],
  // Below 8 a fast human clicker starts to reach it; above 20 a per-tick scaffold slips through.
  maxPlacesPerSecond: [8, 10, 12, 15, 20],
  gracePeriodMs: [0, 2000, 5000, 10_000],
  'rateLimit.maxAlerts': [5, 10, 20, 30, 50],
  'rateLimit.timeWindowMs': [60_000, 300_000, 600_000, 1_800_000],
  'autoWdr.maxPerPlayerPerSession': [1, 2, 3, 5],
};

const CHECK_BOOLEANS = ['enabled', 'autoWdr', 'runCheckOnSelf'];
const GLOBAL_BOOLEANS = ['rateLimit.enabled', 'autoWdr.enabled'];

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

function formatMs(ms: number): string {
  if (ms === 0) return 'off';
  if (ms % 60_000 === 0) return `${ms / 60_000}min`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

export function pageCount(cfg: AnticheatConfig): number {
  return Math.max(1, Math.ceil(Object.keys(cfg.checks).length / CHECKS_PER_PAGE));
}

function clampPage(cfg: AnticheatConfig, page: number): number {
  return Math.min(pageCount(cfg), Math.max(1, Math.floor(page) || 1));
}

/** `[-] value [+]` row. `command` is the `/proxal ac set …` prefix without the direction. */
function stepper(label: string, display: string, command: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 12)}` },
    { text: '§c[-]', clickEvent: cmd(`${command} down`), hoverEvent: hover(`§cLower ${label}`) },
    { text: ` §f${pad(display, 8)}` },
    { text: '§a[+]', clickEvent: cmd(`${command} up`), hoverEvent: hover(`§aRaise ${label}`) },
  ];
}

function toggleRow(label: string, value: boolean, command: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, 12)}` },
    {
      text: `[${value ? '§aON§f' : '§cOFF§f'}]`,
      clickEvent: cmd(`${command} toggle`),
      hoverEvent: hover('§eClick to toggle'),
    },
  ];
}

/** `Proxal › Anticheat [› title]`. */
function header(title?: string): ChatComponent[] {
  return breadcrumb(title
    ? [{ label: 'Proxal', command: '/proxal' }, { label: 'Anticheat', command: '/proxal ac config' }, { label: title }]
    : [{ label: 'Proxal', command: '/proxal' }, { label: 'Anticheat' }]);
}

export function renderOverview(cfg: AnticheatConfig, page: number): ChatComponent[] {
  const current = clampPage(cfg, page);
  const names = Object.keys(cfg.checks);
  const slice = names.slice((current - 1) * CHECKS_PER_PAGE, current * CHECKS_PER_PAGE);

  const out: ChatComponent[] = [...header()];

  out.push({ text: '\n§7Anticheat  ' });
  out.push({
    text: '[§aON§f]',
    clickEvent: cmd('/proxal ac off'),
    hoverEvent: hover('§eClick to switch the plugin off'),
  });
  out.push({ text: '  §8|  ' });
  out.push({
    text: '§e[Global settings]',
    clickEvent: cmd('/proxal ac config global'),
    hoverEvent: hover('§7Grace period, rate limit, auto-report'),
  });
  out.push({ text: '\n' });

  for (const name of slice) {
    const check = cfg.checks[name];
    out.push({ text: '\n' });
    out.push({
      text: check.enabled ? '§a✔' : '§c✘',
      clickEvent: cmd(`/proxal ac set ${name} enabled toggle ${current}`),
      hoverEvent: hover(`§eToggle ${name}`),
    });
    out.push({
      text: ` §e${pad(name, 14)}`,
      clickEvent: cmd(`/proxal ac config ${name}`),
      hoverEvent: hover(`§7Open ${name} settings`),
    });
    out.push({ text: `§8VL ${pad(String(check.vl), 4)}` });
    out.push({
      text: '§8[±]',
      clickEvent: cmd(`/proxal ac config ${name}`),
      hoverEvent: hover(`§7Open ${name} settings`),
    });
  }

  out.push({ text: '\n' });
  if (current > 1) {
    out.push({
      text: '\n§8[« Prev]',
      clickEvent: cmd(`/proxal ac config ${current - 1}`),
      hoverEvent: hover('§7Previous page'),
    });
  } else {
    out.push({ text: '\n§8        ' });
  }
  out.push({ text: `  §7${current}/${pageCount(cfg)}  ` });
  if (current < pageCount(cfg)) {
    out.push({
      text: '§8[Next »]',
      clickEvent: cmd(`/proxal ac config ${current + 1}`),
      hoverEvent: hover('§7Next page'),
    });
  }

  out.push(...footer('/proxal'));
  return out;
}

export function renderCheck(cfg: AnticheatConfig, name: string): ChatComponent[] | null {
  const check: CheckConfig | undefined = cfg.checks[name];
  if (!check) return null;

  const out: ChatComponent[] = [...header(name)];
  const set = (field: string): string => `/proxal ac set ${name} ${field}`;

  out.push(...toggleRow('Status', check.enabled, set('enabled')));
  out.push(...stepper('VL', String(check.vl), set('vl')));
  out.push(...stepper('Cooldown', formatMs(check.cooldownMs), set('cooldownMs')));
  out.push(...stepper('Buffer', String(check.alertBuffer), set('alertBuffer')));
  out.push(...toggleRow('Auto /wdr', check.autoWdr, set('autoWdr')));

  if (check.runCheckOnSelf !== undefined) {
    out.push(...toggleRow('On self', check.runCheckOnSelf, set('runCheckOnSelf')));
  }
  if (check.maxPlacesPerSecond !== undefined) {
    out.push(...stepper('Max place/s', String(check.maxPlacesPerSecond), set('maxPlacesPerSecond')));
  }

  out.push({ text: `\n§8Alerts fire at VL ${check.vl}, then every ${check.alertBuffer}.` });
  out.push(...footer(`/proxal ac config ${pageOf(cfg, name)}`));
  return out;
}

function pageOf(cfg: AnticheatConfig, name: string): number {
  const index = Object.keys(cfg.checks).indexOf(name);
  if (index === -1) return 1;
  return Math.floor(index / CHECKS_PER_PAGE) + 1;
}

export function renderGlobal(cfg: AnticheatConfig): ChatComponent[] {
  const out: ChatComponent[] = [...header('Global settings')];
  const set = (field: string): string => `/proxal ac set global ${field}`;

  out.push(...stepper('Grace', formatMs(cfg.gracePeriodMs), set('gracePeriodMs')));
  out.push({ text: '\n§8Checks pause this long after joining or respawning.' });

  out.push({ text: '\n' });
  out.push(...toggleRow('Rate limit', cfg.rateLimit.enabled, set('rateLimit.enabled')));
  out.push(...stepper('Max alerts', String(cfg.rateLimit.maxAlerts), set('rateLimit.maxAlerts')));
  out.push(...stepper('Per window', formatMs(cfg.rateLimit.timeWindowMs), set('rateLimit.timeWindowMs')));

  out.push({ text: '\n' });
  out.push(...toggleRow('Auto /wdr', cfg.autoWdr.enabled, set('autoWdr.enabled')));
  out.push(...stepper('Max reports', String(cfg.autoWdr.maxPerPlayerPerSession), set('autoWdr.maxPerPlayerPerSession')));
  out.push({ text: '\n§8Auto-reports need the per-check switch as well.' });

  out.push(...footer('/proxal ac config 1'));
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

/** Applies one click. Returns false for unknown targets/fields so the caller can complain. */
export function applyStep(
  cfg: AnticheatConfig,
  target: string,
  field: string,
  dir: 'up' | 'down' | 'toggle',
): boolean {
  const isGlobal = target === 'global';
  const booleans = isGlobal ? GLOBAL_BOOLEANS : CHECK_BOOLEANS;
  const ladderKey = isGlobal ? field : field;
  const ladder = LADDERS[ladderKey];

  if (!isGlobal && !cfg.checks[target]) return false;
  if (!booleans.includes(field) && !ladder) return false;

  const segments = field.split('.');
  const leaf = segments[segments.length - 1];
  const container = isGlobal
    ? readNested(cfg as unknown as Record<string, unknown>, segments.slice(0, -1))
    : (cfg.checks[target] as unknown as Record<string, unknown>);
  if (!container) return false;

  if (booleans.includes(field)) {
    if (dir !== 'toggle') return false;
    container[leaf] = !container[leaf];
    return true;
  }

  if (dir === 'toggle') return false;
  const current = typeof container[leaf] === 'number'
    ? (container[leaf] as number)
    : ladder[0];
  container[leaf] = stepLadder(ladder, current, dir);
  return true;
}
