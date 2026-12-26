import type { Plugin, PluginApi } from '../../src/plugin/api';
import { commandContext } from '../_lib/command';
import { AlertManager } from './AlertManager';
import { AnticheatEngine } from './AnticheatEngine';
import { anticheatCommand } from './Command';
import type { AnticheatConfig } from './types';

const KEPT_ALERTS = 200;

export default class Anticheat implements Plugin<AnticheatConfig> {
  private alerts: Array<{ time: number; player: string; check: string; vl: number }> = [];

  onEnable(api: PluginApi<AnticheatConfig>): void {
    const config = api.config.values;
    const engine = new AnticheatEngine({
      getConfig: () => config,
      // A new one for each stay on Proxal, which is what the limit on reports counts by.
      alerts: new AlertManager({
        sendToClient: (name, data) => api.client.send(name, data),
        sendToServer: (_name, data) => { api.server.command(data['message'] as string); },
      }, () => config, api.ui.prefix, () => api.state.teams),
      log: api.logger,
      getBlock: (x, y, z) => api.getBlock(x, y, z),
      onViolation: (player, check, vl) => {
        api.events.emit('violation', { player, check, vl });
        this.alerts = [...this.alerts, { time: Date.now(), player, check, vl }].slice(-KEPT_ALERTS);
        api.dashboard.show(this.alerts);
      },
    });
    engine.setSelfName(api.client.username);
    engine.subscribe(api.packets);
    // Observed players never send a block_place we can see, so their placements are
    // recovered from world updates instead.
    api.events.on('blockUpdate', update => engine.handleBlockUpdate(update));
    if (api.server.joined) engine.adopt(api.state);

    api.events.on('serverChange', () => engine.startGracePeriod());
    api.commands.on('ac', args => anticheatCommand(commandContext(api), engine, args));
    api.ui.menuEntry({
      label: 'Anticheat', icon: 'anticheat', order: 30, command: '/proxal ac config',
      summary: () => {
        const checks = Object.values(config.checks);
        return `§7${checks.filter(check => check.enabled).length}/${checks.length} checks`;
      },
    });
  }
}
