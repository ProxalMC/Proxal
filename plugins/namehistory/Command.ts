import { CommandContext, stepSetting } from '../_lib/command';
import * as NameHistoryMenu from './ConfigMenu';
import type { NameHistoryConfig } from './types';

export interface INameHistoryForCmd {
  show(username: string): Promise<void>;
  clearCache(): void;
}

/** `/proxal nh <player>` plus the handful of settings the lookup honours. */
export async function nameHistoryCommand(ctx: CommandContext<NameHistoryConfig>, nameHistory: INameHistoryForCmd, args: string[]): Promise<void> {
  const nh = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '' || sub === 'config') {
    ctx.showMenu(NameHistoryMenu.renderMenu(nh));
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    if (stepSetting(ctx, '/proxal nh set', args.slice(1), (field, dir) => NameHistoryMenu.applyStep(nh, field, dir))) {
      ctx.showMenu(NameHistoryMenu.renderMenu(nh));
    }
    return;
  }

  if (sub === 'amount') {
    const amount = parseInt(args[1] ?? '', 10);
    if (!Number.isFinite(amount) || amount < 1) {
      ctx.sendChat('§cUsage: /proxal nh amount <number ≥ 1>');
      return;
    }
    nh.historyAmount = amount;
    ctx.save();
    ctx.sendChat(`§aName history now shows §f${amount}§a names.`);
    return;
  }

  if (sub === 'clearcache') {
    nameHistory.clearCache();
    ctx.sendChat('§aCleared the name history cache.');
    return;
  }

  // Anything else is a player name — the common case.
  await nameHistory.show(args[0]);
}
