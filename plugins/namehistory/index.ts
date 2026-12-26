import type { Plugin, PluginApi, PluginBase } from '../../src/plugin/api';
import { StatsCache } from '../../src/sdk';
import { commandContext } from '../_lib/command';
import { http } from '../_lib/http';
import { nameHistoryCommand } from './Command';
import { NameHistoryApi } from './NameHistoryApi';
import { NameHistoryService } from './NameHistoryService';
import type { NameHistoryConfig, NameHistoryEntry } from './types';

export default class NameHistory implements Plugin<NameHistoryConfig> {
  private cache!: StatsCache<NameHistoryEntry[] | null>;

  onLoad({ config }: PluginBase<NameHistoryConfig>): void {
    this.cache = new StatsCache(() => config.values.cacheTtlMs);
  }

  onEnable(api: PluginApi<NameHistoryConfig>): void {
    const service = new NameHistoryService({
      api: new NameHistoryApi(http),
      cache: this.cache,
      resolveUuid: username => api.players.uuid(username),
      getConfig: () => api.config.values,
      sendChat: lines => api.ui.chat(lines),
      log: api.logger,
    });
    api.commands.on('nh', args => nameHistoryCommand(commandContext(api), service, args));
    api.ui.menuEntry({
      label: 'Name history', icon: 'history', order: 60, command: '/proxal nh config',
      summary: () => `${api.config.values.historyAmount} names`,
    });
  }
}
