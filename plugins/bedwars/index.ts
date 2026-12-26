import type { Plugin, PluginApi, PluginBase } from '../../src/plugin/api';
import { StatsCache } from '../../src/sdk';
import { commandContext } from '../_lib/command';
import { http } from '../_lib/http';
import { settle } from '../_lib/settle';
import type { BlacklistService } from '../blacklist/types';
import { BedwarsEngine, PrivateMode } from './BedwarsEngine';
import { bedwarsCommand } from './Command';
import { HypixelApi, HypixelError } from './HypixelApi';
import { StatsService } from './StatsService';
import type { BedwarsConfig, BedwarsService, PlayerStats } from './types';

export default class Bedwars implements Plugin<BedwarsConfig> {
  private cache!: StatsCache<PlayerStats>;
  private hypixel!: HypixelApi;
  /** Pinned by hand, so it outlasts the server. */
  private privateMode: PrivateMode = 'auto';
  private engine: BedwarsEngine | null = null;
  private dashboard!: PluginBase['dashboard'];

  onLoad({ config, dashboard }: PluginBase<BedwarsConfig>): void {
    this.dashboard = dashboard;
    this.cache = new StatsCache(() => config.values.cacheTtlMs);
    this.hypixel = new HypixelApi(http, () => config.values.hypixelApiKey);
  }

  onEnable(api: PluginApi<BedwarsConfig>): void {
    const config = api.config.values;
    // debugChat is a switch of its own: its output shows at any log level.
    const debug = (message: string): void => api.logger[config.debugChat ? 'info' : 'debug'](message);
    const blacklist = (): BlacklistService | null => api.services.get('blacklist');

    const stats = new StatsService({
      api: this.hypixel,
      cache: this.cache,
      resolveUuid: (username) => {
        if (config.debugChat && !api.players.inTab(username)) debug(`tab list miss for "${username}"`);
        return api.players.uuid(username);
      },
      // A batch drops a player whose lookup failed, and this is the only place that learns why.
      onError: (err) => {
        const detail = err instanceof HypixelError ? `${err.kind}: ${err.message}` : err instanceof Error ? (err.stack ?? err.message) : String(err);
        api.logger.error(`lookup failed: ${detail}`);
        engine.reportError(err);
      },
    });
    const engine = this.engine = new BedwarsEngine({
      getConfig: () => config,
      stats,
      sendChat: lines => api.ui.chat(lines),
      sendCommand: command => api.server.command(command),
      getTeams: () => api.state.teams,
      getSelfName: () => api.client.username,
      log: { error: api.logger.error, debug },
      refreshTab: username => api.ui.refreshTab(username),
      getSidebarLines: () => api.sidebar(),
      getSidebarTitle: () => api.state.objectives.get(api.state.sidebarObjective)?.displayName,
      badges: username => blacklist()?.chatBadges(username) ?? '',
      prefetchBadges: usernames => settle(blacklist()?.prefetch(usernames)),
      icon: name => api.ui.glyph(name),
    });
    engine.setPrivateMode(this.privateMode);
    engine.subscribe(api.packets);
    engine.start();

    api.ui.tabNames((username) => {
      const name = engine.tabName(username);
      return name === null ? null : { name };
    });
    api.ui.actionbar(() => {
      const segment = engine.actionbarSegment();
      // On the same beat, because the segment is what brings the phase up to date.
      api.dashboard.show(engine.game());
      return segment;
    }, 0);
    api.events.on('serverChange', () => engine.reset());
    api.events.on('configChange', () => engine.onConfigChanged());
    api.commands.on('bw', args => bedwarsCommand(commandContext(api), {
      showStats: username => engine.showStats(username),
      requestWho: () => engine.requestWho(),
      clearCache: () => stats.clearCache(),
      onConfigChanged: () => engine.onConfigChanged(),
      describeActionbar: () => engine.describeActionbar(),
      setPrivateMode: mode => engine.setPrivateMode(mode),
      isPrivateGame: () => engine.isPrivateGame(),
      isSuppressed: () => engine.isSuppressed(),
    }, args));
    api.ui.menuEntry({
      label: 'BedWars', icon: 'beds', order: 10, command: '/proxal bw config',
      summary: () => `§7key ${config.hypixelApiKey ? '§aset' : '§cmissing'}`,
    });
    api.services.provide({
      showsGame: () => engine.getPhase() === 'ingame' && !engine.isSuppressed(),
      isQueued: () => engine.isQueued(),
      idle: () => engine.idle(),
      showStats: username => engine.showStats(username),
      hypixelPlayer: uuid => this.hypixel.fetchPlayer(uuid),
    } satisfies BedwarsService);
  }

  onDisable(): void {
    if (!this.engine) return;
    this.privateMode = this.engine.getPrivateMode();
    this.engine.stop();
    this.dashboard.show(null);
  }
}
