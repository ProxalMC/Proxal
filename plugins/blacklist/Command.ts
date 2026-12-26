import { CommandContext, stepSetting } from '../_lib/command';
import * as BlacklistMenu from './ConfigMenu';
import type { BlacklistConfig } from './types';

export interface IBlacklistForCmd {
  check(username: string): Promise<void>;
  test(): Promise<void>;
  clearCache(): void;
  onConfigChanged(): void;
}

/** `/proxal bl` */
export async function blacklistCommand(ctx: CommandContext<BlacklistConfig>, blacklist: IBlacklistForCmd, args: string[]): Promise<void> {
  const bl = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '') {
    ctx.showMenu(BlacklistMenu.renderIndex(bl));
    return;
  }

  if (sub === 'urchinkey' || sub === 'seraphkey') {
    const key = args[1];
    if (!key) {
      ctx.sendChat(`§cUsage: /proxal bl ${sub} <api-key>`);
      return;
    }
    if (sub === 'urchinkey') bl.urchinApiKey = key;
    else bl.seraphApiKey = key;
    ctx.save();
    blacklist.clearCache();
    ctx.sendChat(`§a${sub === 'urchinkey' ? 'Urchin' : 'Seraph'} API key saved. Test it with §e/proxal bl test§a.`);
    if (ctx.menuOpen()) ctx.showMenu(BlacklistMenu.renderSection(bl, 'general'));
    return;
  }

  if (sub === 'test') {
    await blacklist.test();
    return;
  }

  if (sub === 'check') {
    const target = args[1];
    if (!target) {
      ctx.sendChat('§cUsage: /proxal bl check <player>');
      return;
    }
    await blacklist.check(target);
    return;
  }

  if (sub === 'clearcache') {
    blacklist.clearCache();
    ctx.sendChat('§aCleared the blacklist cache.');
    return;
  }

  if (sub === 'config') {
    const section = BlacklistMenu.parseSection(args[1]);
    ctx.showMenu(section ? BlacklistMenu.renderSection(bl, section) : BlacklistMenu.renderIndex(bl));
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    const field = stepSetting(ctx, '/proxal bl set', args.slice(1), (name, dir) => BlacklistMenu.applyStep(bl, name, dir));
    if (!field) return;
    blacklist.onConfigChanged();
    ctx.showMenu(BlacklistMenu.renderSection(bl, BlacklistMenu.sectionOf(field)));
    return;
  }

  ctx.sendChat(`§cUnknown subcommand: /proxal bl ${sub}. Use /proxal help.`);
}
