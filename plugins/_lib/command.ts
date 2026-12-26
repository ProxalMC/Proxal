import type { PluginApi } from '../../src/plugin/api';
import type { ChatComponent } from '../../src/sdk';

/** What the `/proxal` command of a plugin gets to work with. */
export interface CommandContext<T> {
  config: T;
  save(): void;
  sendChat(message: string): void;
  showMenu(components: ChatComponent[]): void;
  menuOpen(): boolean;
  /** One line with something to click, outside the menu. */
  sendComponents(components: ChatComponent[]): void;
  /** `host:port` at which the player reaches Proxal, or null when that is unknown. */
  endpoint(): string | null;
}

export function commandContext<T>(api: PluginApi<T>): CommandContext<T> {
  return {
    config: api.config.values,
    save: () => api.config.save(),
    sendChat: message => api.ui.chat(message),
    showMenu: components => api.ui.menu(components),
    menuOpen: () => api.ui.menuOpen,
    sendComponents: components => api.ui.components(components),
    endpoint: () => api.client.address,
  };
}

/**
 * The `set <field> <up|down|toggle>` that a config menu's buttons send. Returns
 * the field that was changed and saved, or null after telling the player why not.
 */
export function stepSetting(
  ctx: CommandContext<unknown>,
  command: string,
  [field, rawDir]: string[],
  apply: (field: string, dir: 'up' | 'down' | 'toggle') => boolean,
): string | null {
  if (!field || !rawDir) {
    ctx.sendChat(`§cUsage: ${command} <field> <up|down|toggle>`);
    return null;
  }
  const dir = rawDir.toLowerCase();
  if (dir !== 'up' && dir !== 'down' && dir !== 'toggle') {
    ctx.sendChat('§cDirection must be up, down or toggle.');
    return null;
  }
  if (!apply(field, dir)) {
    ctx.sendChat(`§cCannot change ${field}.`);
    return null;
  }
  ctx.save();
  return field;
}
