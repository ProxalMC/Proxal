import type { CommandContext } from '../_lib/command';
import { applyStep, renderCheck, renderGlobal, renderOverview } from './ConfigMenu';
import type { AnticheatConfig } from './types';

type Context = CommandContext<AnticheatConfig>;

export interface IAnticheatForCmd {
  flushViolations(): void;
  lookup(name: string): { username: string; violations: Record<string, number> } | undefined;
}

/** `/proxal ac` */
export function anticheatCommand(ctx: Context, anticheat: IAnticheatForCmd, args: string[]): void {
  const ac = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '') {
    showAnticheatMenu(ctx);
    return;
  }

  if (sub === 'config') {
    showAnticheatMenu(ctx, args[1]);
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    handleAnticheatSet(ctx, args.slice(1));
    return;
  }

  if (sub === 'list') {
    ctx.sendChat('§6Anticheat checks:');
    for (const [name, check] of Object.entries(ac.checks)) {
      ctx.sendChat(`  ${check.enabled ? '§a✔' : '§c✘'} §e${name} §7— VL ${check.vl}`);
    }
    return;
  }

  if (sub === 'flush') {
    anticheat.flushViolations();
    ctx.sendChat('§aCleared all anticheat violations.');
    return;
  }

  if (sub === 'lookup') {
    const wanted = args[1];
    if (!wanted) {
      ctx.sendChat('§cUsage: /proxal ac lookup <player>');
      return;
    }
    const found = anticheat.lookup(wanted);
    if (!found) {
      ctx.sendChat(`§cNo data for ${wanted} this session.`);
      return;
    }
    ctx.sendChat(`§6Violations for ${found.username}:`);
    const rows = Object.entries(found.violations).filter(([, vl]) => vl > 0);
    if (rows.length === 0) {
      ctx.sendChat('  §7none');
      return;
    }
    for (const [check, vl] of rows) {
      ctx.sendChat(`  §5${check}§7: §c${vl}`);
    }
    return;
  }

  // /proxal ac <check> on|off
  const checkName = Object.keys(ac.checks).find(n => n.toLowerCase() === sub);
  if (!checkName) {
    ctx.sendChat(`§cUnknown check: ${args[0]}. Use /proxal ac list.`);
    return;
  }
  const state = (args[1] ?? '').toLowerCase();
  if (state !== 'on' && state !== 'off') {
    ctx.sendChat(`§cUsage: /proxal ac ${checkName} <on|off>`);
    return;
  }
  ac.checks[checkName].enabled = state === 'on';
  ctx.save();
  ctx.sendChat(`§a${checkName} ${state === 'on' ? 'enabled' : 'disabled'}.`);
}

/** `/proxal ac config [page|check|global]` — renders one screen of the clickable menu. */
function showAnticheatMenu(ctx: Context, target?: string): void {
  const ac = ctx.config;

  if (!target || /^\d+$/.test(target)) {
    ctx.showMenu(renderOverview(ac, target ? parseInt(target, 10) : 1));
    return;
  }
  if (target.toLowerCase() === 'global') {
    ctx.showMenu(renderGlobal(ac));
    return;
  }

  const checkName = Object.keys(ac.checks).find(n => n.toLowerCase() === target.toLowerCase());
  if (!checkName) {
    ctx.sendChat(`§cUnknown check: ${target}. Use /proxal ac config.`);
    return;
  }
  ctx.showMenu(renderCheck(ac, checkName)!);
}

/**
 * `/proxal ac set <check|global> <field> <up|down|toggle> [overviewPage]`
 * A trailing page number means the click came from the overview, so we
 * re-render that page instead of the detail screen.
 */
function handleAnticheatSet(ctx: Context, args: string[]): void {
  const [rawTarget, field, rawDir, overviewPage] = args;
  if (!rawTarget || !field || !rawDir) {
    ctx.sendChat('§cUsage: /proxal ac set <check|global> <field> <up|down|toggle>');
    return;
  }

  const ac = ctx.config;
  const target = rawTarget.toLowerCase() === 'global'
    ? 'global'
    : Object.keys(ac.checks).find(n => n.toLowerCase() === rawTarget.toLowerCase());
  if (!target) {
    ctx.sendChat(`§cUnknown check: ${rawTarget}. Use /proxal ac config.`);
    return;
  }

  const dir = rawDir.toLowerCase();
  if (dir !== 'up' && dir !== 'down' && dir !== 'toggle') {
    ctx.sendChat('§cDirection must be up, down or toggle.');
    return;
  }

  if (!applyStep(ac, target, field, dir)) {
    ctx.sendChat(`§cCannot change ${rawTarget}.${field}.`);
    return;
  }
  ctx.save();

  if (overviewPage !== undefined) {
    ctx.showMenu(renderOverview(ac, parseInt(overviewPage, 10)));
  } else if (target === 'global') {
    ctx.showMenu(renderGlobal(ac));
  } else {
    ctx.showMenu(renderCheck(ac, target)!);
  }
}
