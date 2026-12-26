import * as path from 'path';
import { AuthManager } from '../auth/AuthManager';
import { ConfigManager } from '../config/ConfigManager';
import { PROXAL_DIR, VERSION } from '../constants';
import { PluginManager } from '../plugin/PluginManager';
import { Store } from '../plugin/Store';
import { ProxalConfig } from '../types/config';
import { ProxyEvent } from '../types/events';
import { Logger } from '../utils/Logger';
import { fetchJson } from '../utils/http';
import { Dashboard } from '../ws/Dashboard';
import { createDashboardToken } from '../ws/DashboardToken';
import { WebSocketBroadcaster } from '../ws/WebSocketBroadcaster';
import { ActionbarHub } from './Actionbar';
import { toLegacyText } from './ChatText';
import { CommandHandler, CORE_COMMANDS } from './CommandHandler';
import { GameStateTracker } from './GameStateTracker';
import { Mojang } from './Mojang';
import { PacketBus } from './PacketBus';
import { ProxyCore } from './ProxyCore';
import { ServerSwitcher } from './ServerSwitcher';
import { TabNames } from './TabNames';
import { UpdateCheck } from './UpdateCheck';
import { WebRoutes } from './WebRoutes';
import { Whitelist } from './Whitelist';

/** `position` of a chat packet that is not chat. */
const ACTION_BAR = 2;

export interface CoreOptions {
  /** Where the page of the dashboard is. */
  dashboardDir: string;
  /** Everything Proxal writes. */
  dataDir: string;
  /** The plugins that come with Proxal. */
  bundledPlugins: string;
  log: Logger;
  flags?: { port?: number; offline?: boolean; unsafeMode?: boolean };
}

export type Core = ReturnType<typeof createCore>;

/**
 * Proxal without any feature: it connects, passes packets on, and lets plugins do
 * the rest. Nothing in here may know a plugin or a server by name.
 */
export function createCore(options: CoreOptions) {
  const { dataDir, log } = options;
  const configManager = new ConfigManager(dataDir);

  // First, so that the page also has what was logged while Proxal started.
  const dashboard: Dashboard = new Dashboard({
    dir: options.dashboardDir,
    keyFile: path.join(dataDir, 'auth_cache', 'dashboard-keys.json'),
    icons: () => plugins.allGlyphs(),
  });
  log.onLine = (level, message) => dashboard.push({ type: 'log', level, message });

  const config: ProxalConfig = configManager.load();
  configManager.applyOverrides(config, options.flags ?? {});
  log.setLevel(config.logLevel);

  const bus = new PacketBus(config.unsafeMode, msg => log.error(msg));
  const tracker = new GameStateTracker();
  tracker.subscribe(bus);
  const mojang = new Mojang();
  const whitelist = new Whitelist(config, configManager, mojang, log);
  const proxy = new ProxyCore(config, bus, tracker, new AuthManager(config, dataDir), dataDir, log, whitelist);
  const favicon = configManager.loadFavicon(config.favicon ?? path.join(PROXAL_DIR, 'server-icon.png'));
  if (favicon) proxy.setFavicon(favicon);

  const broadcaster = new WebSocketBroadcaster(() => createDashboardToken(path.join(dataDir, 'dashboard', 'token.js')), (msg) => {
    log.error(msg);
    // `/proxal ws on` has already answered by the time a taken port is reported.
    proxy.sendToClient('chat', { message: JSON.stringify({ text: `§c${msg}` }), position: 0 });
  });

  // Set in the Docker image. A checkout is updated with git, so there it stays off.
  const updateCheck = process.env.PROXAL_IMAGE ? new UpdateCheck({
    image: process.env.PROXAL_IMAGE,
    token: process.env.PROXAL_GITHUB_TOKEN,
    current: VERSION,
    fetch: fetchJson,
    sendComponents: components => proxy.sendToClient('chat', { message: JSON.stringify(components), position: 0 }),
    log,
  }) : null;
  updateCheck?.subscribe(bus);

  // One writer for the line above the hotbar, fed by everything that wants a piece of it.
  const actionbar = new ActionbarHub({
    send: text => proxy.sendToClient('chat', { message: JSON.stringify({ text }), position: ACTION_BAR }),
  });
  actionbar.subscribe(bus);

  const web = new WebRoutes(dashboard.serve);
  const ownPlugins = path.resolve(dataDir, config.pluginDir);
  const plugins: PluginManager = new PluginManager({
    bus, proxy, tracker, actionbar, web, config, configManager, log,
    mojang,
    tabNames: new TabNames({ bus, tabList: () => tracker.state.tabList, sendToClient: (name, data) => proxy.sendToClient(name, data) }),
    menu: {
      show: components => commands.showMenu(components),
      isOpen: () => commands.menu.isOpen(),
      run: text => commands.runProxal(text),
      say: text => commands.sendChat(text),
    },
    publish: (type, data) => proxy.emit('proxyEvent', { ...data, type } as ProxyEvent),
    showTab: (id, data) => dashboard.showTab(id, data),
    changed: () => dashboard.pluginsChanged(),
    reserved: CORE_COMMANDS,
  }, [
    { path: options.bundledPlugins, bundled: true },
    { path: ownPlugins, bundled: false },
  ]);
  dashboard.plugins = plugins;
  dashboard.store = new Store(plugins, ownPlugins);
  tracker.onBlockUpdate(update => plugins.tell('blockUpdate', update));
  // Not right at the login: a Microsoft sign-in may come first, and end that connection.
  bus.on('s2c', 'position', () => {
    if (!whitelist.claimed) return;
    whitelist.claimed = false;
    commands.sendChat('§aYou are the first to join, so only you are on the whitelist now. §7Let others in with §f/proxal whitelist add <name>§7.');
  }, 0, { readOnly: true });
  bus.on('s2c', 'login', () => plugins.joined(), 0, { readOnly: true });

  // Chat in both directions, flattened to §-codes, for the page and the event stream. Last of
  // the chat handlers, so that a line some plugin blocked reaches neither.
  const toDashboard = (data: { message?: unknown; position?: unknown }): void => {
    // The action bar repaints all the time, and would push the chat out.
    if (typeof data.message !== 'string' || data.position === ACTION_BAR) return;
    dashboard.push({ type: 'chat', direction: 's2c', message: toLegacyText(data.message) });
  };
  proxy.on('ownChat', (data: { message?: unknown; position?: unknown }) => {
    // Menu screens are there to be clicked in-game. They are what starts with blank lines.
    if (!toLegacyText(String(data.message)).startsWith('\n')) toDashboard(data);
  });
  for (const direction of ['s2c', 'c2s'] as const) {
    bus.on(direction, 'chat', (event) => {
      const data = event.data as { message?: string; position?: number };
      if (direction === 's2c') toDashboard(data);
      if (!broadcaster.running || typeof data.message !== 'string') return;
      broadcaster.broadcast({ type: 'chat', direction, message: toLegacyText(data.message), position: data.position });
    }, 100, { readOnly: true });
  }

  proxy.on('proxyEvent', (event: ProxyEvent) => {
    broadcaster.broadcast(event);
    dashboard.push(event);
    switch (event.type) {
      case 'connect':
        log.info(`Player connected: ${event.clientAddress}`);
        updateCheck?.connected();
        break;
      case 'disconnect':
        log.info(`Disconnected: ${event.reason}`);
        plugins.playerLeft(event.reason);
        // Nothing to paint on a bar nobody is looking at.
        actionbar.stop();
        break;
      // Comes ahead of every connection, whether from a login, a switch or a reconnect.
      case 'connecting':
        plugins.connectionOpens();
        actionbar.start();
        break;
    }
  });

  const switcher = new ServerSwitcher(config, configManager, proxy, tracker);
  const commands: CommandHandler = new CommandHandler(config, bus, proxy, switcher, plugins, broadcaster, whitelist, dashboard);

  return {
    config, configManager, log, bus, tracker, proxy, broadcaster, dashboard, actionbar, web, plugins, switcher, commands,
    /** Starts the plugins, then lets players in. */
    async start(): Promise<void> {
      plugins.start();
      await proxy.start();
      dashboard.attach(web.server);
      proxy.serveWeb(web.server);
      updateCheck?.start();
      if (config.webSocket.enabled) broadcaster.enable(config.webSocket.port);
    },
    async stop(): Promise<void> {
      await plugins.stop();
      actionbar.stop();
      updateCheck?.stop();
      broadcaster.disable();
      await proxy.close();
    },
  };
}
