import type { Plugin, PluginApi } from '../../src/plugin/api';
import { toLegacyText } from '../../src/sdk';
import { stripColor } from '../_lib/ChatParser';

/** After the other plugins, which may have a use for the line, and before the dashboard. */
const PRIORITY = 90;

export default class ChatFilter implements Plugin<{ filters: string[] }> {
  onEnable(api: PluginApi<{ filters: string[] }>): void {
    api.packets.on('s2c', 'chat', (event) => {
      // From 1.19 on, what a player signed has to reach the client.
      if (!event.canModify) return;
      const line = stripColor(toLegacyText(String(event.data['message'])));
      if (api.config.values.filters.some(text => line.includes(text))) event.cancel();
    }, PRIORITY);
  }
}
