import type { Plugin, PluginApi } from '../../src/plugin/api';
import type { ChatComponent } from '../../src/sdk';
import type { BedwarsService } from '../bedwars/types';
import { Guide } from './Guide';
import { labelOf, parseLayout } from './Layout';
import type { Layout } from './Layout';

const NAME = /^\w{1,16}$/;

function render({ player, quickBuy, hotbar }: Layout): ChatComponent[] {
  const row = (ids: Array<string | null>): string => ids.map(id => (id ? `§f${labelOf(id)}` : '§8empty')).join('§8, ');
  const lines = [
    `§6BedWars shop of §e${player}`,
    ...(quickBuy ? [0, 7, 14].map((from, i) => `§e${i + 1}. §f${row(quickBuy.slice(from, from + 7))}`) : ['§7Quick Buy: never changed']),
    hotbar ? `§eHotbar: §f${row(hotbar)}` : '§7Hotbar: never changed',
  ];
  return [
    { text: `${lines.join('\n')}\n` },
    {
      text: '§a[Copy]',
      clickEvent: { action: 'run_command', value: `/proxal shop ${player} copy` },
      hoverEvent: { action: 'show_text', value: '§7Shows you what to click on in the BedWars lobby' },
    },
  ];
}

export default class QuickBuy implements Plugin {
  private guide: Guide | null = null;

  onEnable(api: PluginApi): void {
    let shown: Layout | null = null;

    const lookUp = async (name: string): Promise<Layout | null> => {
      const uuid = await api.players.uuid(name);
      const answer = uuid && await api.services.get<BedwarsService>('bedwars')?.hypixelPlayer(uuid);
      return answer ? parseLayout(name, answer) : null;
    };

    const shop = async ([name, action]: string[]): Promise<void> => {
      if (!name) {
        const { guide } = this;
        guide?.stop();
        api.ui.chat(guide ? '§aStopped copying.' : '§7Use §f/proxal shop <player>§7 to see a BedWars shop layout.');
        this.guide = null;
        return;
      }
      if (!NAME.test(name)) {
        api.ui.chat(`§c${name} is not a player name.`);
        return;
      }
      // The button copies what is on screen.
      const layout = action === 'copy' && shown?.player === name ? shown : await lookUp(name);
      if (!layout) {
        api.ui.chat(`§cHypixel does not know ${name}. It may be a nick.`);
        return;
      }
      if (!layout.quickBuy && !layout.hotbar) {
        api.ui.chat(`§c${name} never changed their shop, so there is nothing to copy.`);
        return;
      }
      shown = layout;
      if (action !== 'copy') {
        api.ui.components(render(layout));
        return;
      }
      this.guide?.stop();
      this.guide = new Guide(layout, (packet, data) => api.client.send(packet, data), text => api.ui.chat(text));
      api.ui.chat([
        `§aCopying the shop of ${layout.player}. §7In the BedWars lobby, open the Bed Wars Menu and click on the emerald blocks.`,
        '§7Every click is yours. §f/proxal shop§7 stops it.',
      ]);
    };
    api.commands.on('shop', args => shop(args).catch((err: Error) => api.ui.chat(`§cThe shop could not be looked up: §7${err.message}`)));

    api.packets.on('s2c', 'open_window', ({ data }) => this.guide?.onOpen(data));
    api.packets.on('s2c', 'close_window', () => this.guide?.onClose());
    api.packets.on('c2s', 'close_window', () => this.guide?.onClose());
    api.packets.on('s2c', 'window_items', ({ data }) => this.guide?.onItems(data));
    api.packets.on('s2c', 'set_slot', ({ data }) => this.guide?.onSlot(data));
    api.packets.on('c2s', 'window_click', ({ data }) => this.guide?.onClick(data));
  }

  onDisable(): void {
    this.guide?.stop();
    this.guide = null;
  }
}
