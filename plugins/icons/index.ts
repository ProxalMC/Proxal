import * as path from 'path';
import type { Plugin, PluginApi, PluginBase } from '../../src/plugin/api';
import { commandContext } from '../_lib/command';
import { DOWNLOAD_PATH, iconsCommand, IconsConfig } from './Command';
import { Pack, PackOffer, readPack } from './PackOffer';
import { DEFAULT_TAG_ICONS, glyphFor } from './TagIcons';

export default class Icons implements Plugin<IconsConfig> {
  private pack: Pack | null = null;
  private offer: PackOffer | null = null;
  private refreshTab = (): void => {};

  onLoad(base: PluginBase<IconsConfig>): void {
    const { values } = base.config;
    this.pack = readPack(path.join(__dirname, 'proxal-icons.zip'), base.logger);
    if (this.pack) for (const address of [DOWNLOAD_PATH, this.pack.path]) base.web.on(address, this.pack.serve);
    base.glyphs({
      // Null means text, so that without the pack nobody gets to see blank cells.
      get: name => (this.offer?.loaded ? glyphFor(name, values.glyphs) : null),
      all: () => Object.fromEntries(Object.keys(DEFAULT_TAG_ICONS).flatMap((name) => {
        const glyph = glyphFor(name, values.glyphs);
        return glyph ? [[glyph, name]] : [];
      })),
    });
  }

  onEnable(api: PluginApi<IconsConfig>): void {
    const offer = this.offer = new PackOffer({
      pack: this.pack,
      installed: () => api.config.values.installed,
      endpoint: () => api.client.address,
      sendToClient: (name, data) => api.client.send(name, data),
      sendChat: lines => api.ui.chat(lines),
      // The tab list is drawn with them.
      onChange: () => { api.ui.refreshTab(); },
      log: api.logger,
    });
    offer.subscribe(api.packets);
    const refresh = (): void => {
      offer.refresh();
      api.ui.refreshTab();
    };
    this.refreshTab = () => { api.ui.refreshTab(); };
    if (api.server.joined) offer.inWorld();
    api.events.on('configChange', refresh);
    api.commands.on('icons', args => iconsCommand(commandContext(api), { switchOff: () => api.switchOff(), refresh }, args));
  }

  onDisable(): void {
    this.offer = null;
    // The names in the tab list still have the icons in them.
    this.refreshTab();
  }
}
