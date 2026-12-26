import type { CommandContext } from '../_lib/command';

/** For installing by hand. Unlike the offered address it stays the same when the icons change. */
export const DOWNLOAD_PATH = '/proxal-icons.zip';

export interface IconsConfig {
  /** The player put the pack into the game by hand. */
  installed: boolean;
  glyphs: Array<{ name: string; glyph?: string }>;
}

/**
 * `/proxal icons [on|off|manual]`, the pack's icons or plain text, everywhere.
 * `on` also offers the pack again, say after a server replaced it.
 */
export function iconsCommand(ctx: CommandContext<IconsConfig>, icons: { switchOff(): void; refresh(): void }, args: string[]): void {
  const cfg = ctx.config;
  const state = (args[0] ?? '').toLowerCase();

  if (!['', 'on', 'off', 'manual'].includes(state)) {
    ctx.sendChat('§cUsage: /proxal icons [on|off|manual]');
    return;
  }

  cfg.installed = state === 'manual';
  ctx.save();
  if (state === '' || state === 'off') {
    ctx.sendChat('§cIcons OFF §7— badges show as §8[§6CC§8]§7 again.');
    icons.switchOff();
    return;
  }
  icons.refresh();
  if (state === 'on') {
    ctx.sendChat('§aIcons ON §7— they show once the game has loaded the Proxal pack.');
    return;
  }
  const url = `http://${ctx.endpoint() ?? 'localhost:25565'}${DOWNLOAD_PATH}`;
  ctx.sendChat('§aIcons ON §7— now install the pack by hand:');
  ctx.sendComponents([
    { text: ' §71. Download ' },
    { text: `§b§n${url}`, clickEvent: { action: 'open_url', value: url } },
  ]);
  ctx.sendChat(' §72. Put the zip into §f.minecraft/resourcepacks§7, unpacking is not needed.');
  ctx.sendChat(' §73. Switch it on under §fOptions > Resource Packs§7. Until then the icons are wrong characters.');
}
