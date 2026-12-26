import { CommandContext, stepSetting } from '../_lib/command';
import * as SpotifyMenu from './ConfigMenu';
import type { SpotifyConfig } from './types';

export interface ISpotifyForCmd {
  refresh(): Promise<void>;
  onConfigChanged(): void;
  describe(): string[];
}

/** `/proxal sp` — the Spotify line on the action bar and everything around it. */
export async function spotifyCommand(ctx: CommandContext<SpotifyConfig>, spotify: ISpotifyForCmd, args: string[]): Promise<void> {
  const cfg = ctx.config;
  const sub = (args[0] ?? '').toLowerCase();

  if (sub === '') {
    for (const line of spotify.describe()) ctx.sendChat(line);
    ctx.sendChat('§7Settings: §e/proxal sp config');
    return;
  }

  if (sub === 'config') {
    const section = SpotifyMenu.parseSection(args[1]);
    ctx.showMenu(section ? SpotifyMenu.renderSection(cfg, section) : SpotifyMenu.renderIndex(cfg));
    return;
  }

  if (sub === 'user') {
    const id = (args[1] ?? '').trim();
    if (!/^\d{5,25}$/.test(id)) {
      ctx.sendChat('§cUsage: /proxal sp user <discord user id> §8(the numeric id, not the handle)');
      return;
    }
    cfg.userId = id;
    ctx.save();
    spotify.onConfigChanged();
    ctx.sendChat(`§aSpotify now reads Discord user §f${id}§a.`);
    if (ctx.menuOpen()) ctx.showMenu(SpotifyMenu.renderSection(cfg, 'general'));
    return;
  }

  if (sub === 'refresh') {
    await spotify.refresh();
    for (const line of spotify.describe()) ctx.sendChat(line);
    return;
  }

  // Emitted by the config menu's buttons.
  if (sub === 'set') {
    const field = stepSetting(ctx, '/proxal sp set', args.slice(1), (name, dir) => SpotifyMenu.applyStep(cfg, name, dir));
    if (!field) return;
    spotify.onConfigChanged();
    ctx.showMenu(SpotifyMenu.renderSection(cfg, SpotifyMenu.sectionOf(field)));
    return;
  }

  ctx.sendChat(`§cUnknown subcommand: /proxal sp ${sub}. Use /proxal help.`);
}
