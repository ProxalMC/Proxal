import { CommandContext, stepSetting } from '../_lib/command';
import * as BedwarsMenu from './ConfigMenu';
import type { BedwarsConfig } from './types';

export interface IBedwarsForCmd {
  showStats(username: string): Promise<void>;
  requestWho(): void;
  clearCache(): void;
  onConfigChanged(): void;
  describeActionbar(): string[];
  /** Pins the private-game state by hand; returns what it settled on. */
  setPrivateMode(mode: 'auto' | 'on' | 'off'): boolean;
  isPrivateGame(): boolean;
  isSuppressed(): boolean;
}

/** `/proxal bw` */
export async function bedwarsCommand(ctx: CommandContext<BedwarsConfig>, bedwars: IBedwarsForCmd, args: string[]): Promise<void> {
  const bw = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '') {
    ctx.showMenu(BedwarsMenu.renderIndex(bw));
    return;
  }

  if (sub === 'setkey') {
    const key = args[1];
    if (!key) {
      ctx.sendChat('§cUsage: /proxal bw setkey <hypixel-api-key>');
      return;
    }
    bw.hypixelApiKey = key;
    ctx.save();
    bedwars.clearCache();
    ctx.sendChat('§aHypixel API key saved.');
    // The key row suggests this command, so a menu is usually still open.
    if (ctx.menuOpen()) ctx.showMenu(BedwarsMenu.renderSection(bw, 'general'));
    return;
  }

  if (sub === 'stats') {
    const target = args[1];
    if (!target) {
      ctx.sendChat('§cUsage: /proxal bw stats <player>');
      return;
    }
    await bedwars.showStats(target);
    return;
  }

  if (sub === 'who') {
    bedwars.requestWho();
    return;
  }

  if (sub === 'clearcache') {
    bedwars.clearCache();
    ctx.sendChat('§aCleared the BedWars stats cache.');
    return;
  }

  if (sub === 'sidebar') {
    const lines = bedwars.describeActionbar();
    for (const line of lines) ctx.sendChat(line);
    return;
  }

  if (sub === 'debug') {
    const state = (args[1] ?? '').toLowerCase();
    if (state !== 'on' && state !== 'off') {
      ctx.sendChat('§cUsage: /proxal bw debug <on|off>');
      return;
    }
    bw.debugChat = state === 'on';
    ctx.save();
    ctx.sendChat(`§aChat debug logging ${state === 'on' ? 'enabled' : 'disabled'}. Watch logs/proxal.log.`);
    return;
  }

  if (sub === 'private') {
    const mode = (args[1] ?? '').toLowerCase();
    if (mode !== 'on' && mode !== 'off' && mode !== 'auto' && mode !== '') {
      ctx.sendChat('§cUsage: /proxal bw private [on|off|auto]');
      return;
    }
    if (mode === 'on' || mode === 'off' || mode === 'auto') {
      // 'off' is "this is not a private game", not "stop the feature" — the
      // feature itself lives on disableInPrivateGames in the config menu.
      bedwars.setPrivateMode(mode);
    }
    const isPrivate = bedwars.isPrivateGame();
    const suppressed = bedwars.isSuppressed();
    ctx.sendChat(`§6Private game: ${isPrivate ? '§ayes' : '§7no'}`
      + ` §8| §7features ${suppressed ? '§coff' : '§aon'}`
      + ` §8| §7gating ${bw.disableInPrivateGames ? '§aon' : '§coff'}`);
    ctx.sendChat('§8/proxal bw private <on|off|auto> pins it; auto reads party chat and the queue size.');
    return;
  }

  if (sub === 'config') {
    const section = BedwarsMenu.parseSection(args[1]);
    ctx.showMenu(section ? BedwarsMenu.renderSection(bw, section) : BedwarsMenu.renderIndex(bw));
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    const field = stepSetting(ctx, '/proxal bw set', args.slice(1), (name, dir) => BedwarsMenu.applyStep(bw, name, dir));
    if (!field) return;
    bedwars.onConfigChanged();
    ctx.showMenu(BedwarsMenu.renderSection(bw, BedwarsMenu.sectionOf(field)));
    return;
  }

  ctx.sendChat(`§cUnknown subcommand: /proxal bw ${sub}. Use /proxal help.`);
}
