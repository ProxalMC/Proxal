import type { Plugin, PluginApi } from '../../src/plugin/api';
import { commandContext } from '../_lib/command';
import { http } from '../_lib/http';
import { spotifyCommand } from './Command';
import { LanyardApi } from './LanyardApi';
import { SpotifyEngine } from './SpotifyEngine';
import type { SpotifyConfig } from './types';

export default class Spotify implements Plugin<SpotifyConfig> {
  private engine: SpotifyEngine | null = null;

  onEnable(api: PluginApi<SpotifyConfig>): void {
    const config = api.config.values;
    const engine = this.engine = new SpotifyEngine({
      getConfig: () => config,
      api: new LanyardApi(http),
      sendChat: lines => api.ui.chat(lines),
      sendCommand: command => api.server.command(command),
      icon: name => api.ui.glyph(name),
      log: api.logger,
    });
    engine.subscribe(api.packets);
    engine.start();

    api.ui.actionbar(() => engine.actionbarSegment(), 100);
    api.events.on('configChange', () => engine.onConfigChanged());
    api.commands.on('sp', args => spotifyCommand(commandContext(api), engine, args));
    api.ui.menuEntry({
      label: 'Spotify', icon: 'spotify', order: 50, command: '/proxal sp config',
      summary: () => (config.userId ? 'user set' : '§cno user'),
    });
  }

  onDisable(): void {
    this.engine?.stop();
  }
}
