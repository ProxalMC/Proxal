import type { Plugin, PluginApi } from '../../src/plugin/api';
import { commandContext } from '../_lib/command';
import { aliasCommand, AliasesConfig, expandAlias, findAlias } from './Command';

/** Ahead of the commands of all plugins, so that a name the player chose wins. */
const PRIORITY = -10;

export default class Aliases implements Plugin<AliasesConfig> {
  onEnable(api: PluginApi<AliasesConfig>): void {
    const { values } = api.config;
    api.packets.on('c2s', 'chat', (event) => {
      const message = String(event.data['message']);
      const head = message.split(/\s+/)[0]!;
      if (!head.startsWith('/') || head === '/proxal') return;
      const alias = findAlias(values.aliases, head.slice(1));
      if (!alias) return;
      event.cancel();
      api.commands.run(expandAlias(alias, message.slice(head.length).trim()).trim());
    }, PRIORITY);
    api.commands.on('alias', args => aliasCommand(commandContext(api), args));
    api.ui.menuEntry({ label: 'Aliases', icon: 'alias', order: 90, command: '/proxal alias', summary: () => `${values.aliases.length}` });
  }
}
