import type { Plugin, PluginApi, PluginBase } from '../../src/plugin/api';
import { StatsCache } from '../../src/sdk';
import { commandContext } from '../_lib/command';
import { settle } from '../_lib/settle';
import { findTeamColor } from '../_lib/teams';
import type { BedwarsService } from '../bedwars/types';
import { BlacklistEngine } from './BlacklistEngine';
import { BlacklistService } from './BlacklistService';
import { blacklistCommand } from './Command';
import { FetchJsonClient } from './Http';
import { SeraphApi } from './SeraphApi';
import type { BlacklistConfig, BlacklistEntry, BlacklistService as Provided } from './types';
import { UrchinApi } from './UrchinApi';

export default class Blacklist implements Plugin<BlacklistConfig> {
  private cache!: StatsCache<BlacklistEntry>;
  private urchin!: UrchinApi;
  private seraph!: SeraphApi;
  private engine: BlacklistEngine | null = null;

  onLoad({ config: { values } }: PluginBase<BlacklistConfig>): void {
    const client = new FetchJsonClient();
    this.cache = new StatsCache(() => values.cacheTtlMs);
    this.urchin = new UrchinApi(client, () => values.urchinApiKey);
    this.seraph = new SeraphApi(client, () => values.seraphApiKey);
  }

  onEnable(api: PluginApi<BlacklistConfig>): void {
    const config = api.config.values;
    const { urchin, seraph } = this;
    const bedwars = (): BedwarsService | null => api.services.get('bedwars');

    const engine = this.engine = new BlacklistEngine({
      getConfig: () => config,
      service: new BlacklistService({
        urchin,
        seraph,
        cache: this.cache,
        lookupTabUuid: username => api.players.inTab(username)?.uuid,
        resolveUuid: username => api.players.uuid(username),
        onError: err => engine.reportError(err),
      }),
      sendChat: lines => api.ui.chat(lines),
      sendComponents: components => api.ui.components(components),
      sendCommand: command => api.server.command(command),
      playSound: name => api.ui.sound(name),
      getSelfName: () => api.client.username,
      log: api.logger,
      refreshTab: username => { api.ui.refreshTab(username); },
      isWaitingLobby: () => bedwars()?.isQueued() ?? false,
      // Alerts for a /who go out under the ranking for that same /who.
      settleOutput: () => settle(bedwars()?.idle()),
      glyphFor: name => api.ui.glyph(name),
    });
    engine.subscribe(api.packets);
    engine.start();

    // Only while a game runs: otherwise every name in a lobby would carry a badge.
    api.ui.tabNames((username) => {
      const suffix = config.tabTags && bedwars()?.showsGame() ? engine.badgesFor(username) : null;
      return suffix ? { name: `${findTeamColor(username, api.state.teams) || '§7'}${username}`, suffix } : null;
    }, 10);
    const refresh = (): void => { api.ui.refreshTab(); };
    api.events.on('serverChange', () => engine.reset());
    api.events.on('configChange', refresh);
    api.commands.on('bl', args => blacklistCommand(commandContext(api), {
      check: username => engine.check(username),
      test: () => engine.testKeys(() => urchin.validateKey(), () => seraph.validateKey()),
      clearCache: () => engine.clearCache(),
      onConfigChanged: refresh,
    }, args));
    api.ui.menuEntry({
      label: 'Blacklist', icon: 'blacklist', order: 20, command: '/proxal bl config',
      summary: () => `§7Urchin ${config.urchinApiKey ? '§a✔' : '§c✘'} §7Seraph ${config.seraphApiKey ? '§a✔' : '§c✘'}`,
    });
    api.services.provide({
      chatBadges: username => (config.chatTags ? engine.badgesFor(username) ?? '' : ''),
      prefetch: usernames => engine.prefetch(usernames),
    } satisfies Provided);
  }

  onDisable(): void {
    this.engine?.stop();
  }
}
