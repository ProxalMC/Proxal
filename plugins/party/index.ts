import type { Plugin, PluginApi } from '../../src/plugin/api';
import { onOff } from '../../src/sdk';
import { commandContext } from '../_lib/command';
import type { BedwarsService } from '../bedwars/types';
import { partyCommand } from './Command';
import { PartyEngine } from './PartyEngine';
import type { PartyConfig } from './types';

export default class Party implements Plugin<PartyConfig> {
  private engine: PartyEngine | null = null;

  onEnable(api: PluginApi<PartyConfig>): void {
    const config = api.config.values;
    const engine = this.engine = new PartyEngine({
      getConfig: () => config,
      sendCommand: command => api.server.command(command),
      sendMessage: text => api.ui.chat(text),
      showStats: async (username) => { await api.services.get<BedwarsService>('bedwars')?.showStats(username); },
    });
    engine.subscribe(api.packets);
    engine.start();

    api.events.on('serverChange', () => engine.reset());
    api.commands.on('party', args => partyCommand(commandContext(api), engine, args));
    api.commands.on('/accept', (args) => {
      if (!config.acceptCommand) return false;
      engine.accept(args.join(' '));
      return true;
    });
    api.ui.menuEntry({ label: 'Party', icon: 'party', order: 40, command: '/proxal party config', summary: () => onOff(config.enabled) });
  }

  onDisable(): void {
    this.engine?.stop();
  }
}
