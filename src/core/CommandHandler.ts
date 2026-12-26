import { PacketBus } from './PacketBus';
import { ProxalConfig, ServerEntry } from '../types/config';
import { ChatComponent } from './MenuUi';
import { commandNames, helpText } from './HelpText';
import { MenuSession } from './MenuSession';
import { spacer } from './MenuUi';
import { renderPlugins, renderRoot, renderSystem } from './RootMenu';
import type { Whitelist } from './Whitelist';
import type { PluginManager } from '../plugin/PluginManager';

/** What `/proxal` answers itself, so no plugin can have it. */
export const CORE_COMMANDS: ReadonlySet<string> = new Set([
  'help', 'menu', 'system', 'server', 'addserver', 'removeserver', 'plugins', 'reload', 'dashboard', 'ws', 'reauth', 'whitelist',
]);

export interface IProxyCoreForCmd {
  sendToClient(name: string, data: Record<string, unknown>): void;
  triggerReauth(): void;
  getUsername?(): string | null;
  getServerName?(): string | null;
  getPlayerNames?(): string[];
  getClientEndpoint?(): string | null;
}

export interface IServerSwitcher {
  list(): ServerEntry[];
  add(entry: ServerEntry): void;
  remove(name: string): void;
  switchTo(name: string): Promise<void>;
}

export interface IWsBroadcaster {
  enable(port: number): void;
  disable(): void;
}

export interface IDashboardForCmd {
  issueCode(): string;
  signOut(): void;
}

type Plugins = Pick<PluginManager, 'findCommand' | 'commands' | 'menuEntries' | 'glyph' | 'setEnabled' | 'list' | 'reload' | 'reloadAll'>;

/** As a whole word: a plugin may have commands like /voidlessduos. */
const isProxal = (text: string): boolean => /^\/proxal(\s|$)/.test(text);

export class CommandHandler {
  private config: ProxalConfig;
  private proxyCore: IProxyCoreForCmd;
  private serverSwitcher: IServerSwitcher;
  private wsBroadcaster: IWsBroadcaster;
  /** Mutes server chat while a `/proxal` menu screen is up. */
  readonly menu: MenuSession;

  constructor(
    config: ProxalConfig,
    bus: PacketBus,
    proxyCore: IProxyCoreForCmd,
    serverSwitcher: IServerSwitcher,
    private plugins: Plugins,
    wsBroadcaster: IWsBroadcaster,
    private whitelist: Pick<Whitelist, 'names' | 'add' | 'remove'>,
    private dashboard: IDashboardForCmd | null = null,
  ) {
    this.config = config;
    this.proxyCore = proxyCore;
    this.serverSwitcher = serverSwitcher;
    this.wsBroadcaster = wsBroadcaster;
    this.menu = new MenuSession(bus, (name, data) => this.proxyCore.sendToClient(name, data));
    // Typing anything of your own means you are done with the menu, whoever answers it.
    bus.on('c2s', 'chat', ({ data }) => {
      if (!isProxal(String(data['message']))) this.menu.close();
    }, -1000);

    bus.on('c2s', 'chat', (event) => {
      const data = event.data as { message: string };
      const message = data.message;

      if (isProxal(message)) {
        event.cancel();
        const rest = message.slice('/proxal'.length).trim();
        const parts = rest.split(/\s+/).filter(Boolean);
        this.detach(this.handleProxalCommand(parts), `/proxal ${parts[0] ?? ''}`.trim());
        return;
      }

      if (!message.startsWith('/')) return;

      const head = message.split(/\s+/)[0];
      const own = this.plugins.findCommand(head.toLowerCase());
      // Not active means not there: the server may have a command of that name.
      if (own && own.obstacle === null && own.run(message.split(/\s+/).slice(1)) !== false) event.cancel();
    });

    // Pressing tab asks the server, which is not to see a half-typed /proxal either.
    bus.on('c2s', 'tab_complete', (event) => {
      const { text } = event.data as { text: string };
      if (!isProxal(text)) return;
      event.cancel();
      this.proxyCore.sendToClient('tab_complete', { matches: this.complete(text) });
    });
  }

  /** What the last word of a half-typed `/proxal` line could become. */
  private complete(text: string): string[] {
    const words = text.split(' ');
    const typed = words[words.length - 1]!.toLowerCase();
    if (words.length === 1) return ['/proxal'];
    const options = words.length === 2 ? commandNames(this.plugins.commands()) : this.proxyCore.getPlayerNames?.() ?? [];
    return options.filter(option => option.toLowerCase().startsWith(typed));
  }

  /**
   * Runs a command without holding the packet queue open.
   *
   * Every c2s packet is chained through one serialised queue in ProxyCore, so
   * awaiting a command here stalls everything behind it — including the
   * player's own movement. Several commands do network I/O (`/proxal bl check`,
   * `/proxal nh`, a stats lookup) and `/proxal server` runs a full reconnect, which
   * was seen holding the queue for 3.7 seconds.
   *
   * Detaching is safe because the packet has already been cancelled by the
   * time we get here: nothing downstream is waiting on the result, and what
   * the command sends upstream goes out through the outgoing throttle, which
   * keeps its own order.
   */
  private detach(work: Promise<void>, label: string): void {
    void work.catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err);
      this.sendChat(`§c${label} failed: §7${reason}`);
    });
  }

  private async handleProxalCommand(parts: string[]): Promise<void> {
    const subcommand = parts[0] ?? '';
    const args = parts.slice(1);

    switch (subcommand) {
      case '':
        this.showMenu(renderRoot(this.plugins.menuEntries(), name => this.plugins.glyph(name)));
        break;
      case 'help':
        this.sendChat(helpText(this.plugins.commands()));
        break;
      case 'menu':
        this.handleMenu(args);
        break;
      case 'system':
        this.showSystem();
        break;
      case 'server':
        await this.handleServer(args);
        break;
      case 'addserver':
        this.handleAddServer(args);
        break;
      case 'removeserver':
        this.handleRemoveServer(args);
        break;
      case 'plugins':
        this.handlePlugins(args);
        break;
      case 'reload':
        await this.handleReload(args);
        break;
      case 'dashboard':
        this.handleDashboard(args);
        break;
      case 'ws':
        this.handleWs(args);
        break;
      case 'reauth':
        this.handleReauth();
        break;
      case 'whitelist':
        await this.handleWhitelist(args);
        break;
      default:
        await this.pluginCommand(subcommand, args);
        break;
    }
  }

  private async pluginCommand(name: string, args: string[]): Promise<void> {
    const found = this.plugins.findCommand(name);
    if (!found) {
      this.sendChat(`§cUnknown command: /proxal ${name}. Use /proxal help.`);
      return;
    }
    const wanted = (args[0] ?? '').toLowerCase();
    if (args.length === 1 && (wanted === 'on' || wanted === 'off') && !(found.command.ownSwitch && found.enabled)) {
      this.switchPlugin(found.plugin, wanted === 'on');
      return;
    }
    if (args.length === 0 && found.command.toggle) {
      this.switchPlugin(found.plugin, !found.enabled);
      return;
    }
    if (!found.enabled) {
      this.sendChat(`§c${found.label} is switched off. §7Turn it on with §f/proxal ${name} on§7.`);
      return;
    }
    if (found.obstacle) {
      const where = this.proxyCore.getServerName?.();
      this.sendChat(`§c${found.label} is not active here: §7${found.obstacle}.${where ? ` You are on §f${where}§7.` : ''}`);
      return;
    }
    await found.run(args);
  }

  private switchPlugin(id: string, on: boolean): void {
    this.plugins.setEnabled(id, on);
    const { name, reason } = this.plugins.list().find(plugin => plugin['id'] === id)!;
    this.sendChat(`§a${name} is ${on ? 'on' : 'off'}.${on && reason ? ` §7Not active here: ${reason}.` : ''}`);
  }

  /** Runs a `/proxal` line for a plugin, such as the target of an alias. */
  runProxal(text: string): void {
    this.detach(this.handleProxalCommand(text.slice('/proxal'.length).trim().split(/\s+/).filter(Boolean)), text);
  }

  /** `/proxal menu [close|replay]` — the buttons at the bottom of every screen. */
  private handleMenu(args: string[]): void {
    const sub = (args[0] ?? '').toLowerCase();
    if (sub === 'close') {
      this.menu.close();
      return;
    }
    if (sub === 'replay') {
      if (this.menu.replay() === 0) this.sendChat('§7No hidden messages.');
      return;
    }
    this.showMenu(renderRoot(this.plugins.menuEntries(), name => this.plugins.glyph(name)));
  }

  private showSystem(): void {
    this.showMenu(renderSystem(this.config, {
      servers: this.serverSwitcher.list(),
      currentServer: this.proxyCore.getServerName?.() ?? null,
      pluginCount: this.plugins.list().filter(plugin => plugin['enabled']).length,
    }));
  }

  /**
   * Shows one menu screen: blank lines first so it stands alone, and server
   * chat held back until the menu is closed or left idle.
   */
  showMenu(components: ChatComponent[]): void {
    this.menu.touch();
    this.sendComponents([spacer(), ...components]);
  }

  private async handleServer(args: string[]): Promise<void> {
    if (args.length === 0) {
      const servers = this.serverSwitcher.list();
      this.sendChat(`§6Available servers (${servers.length}):`);
      for (const s of servers) {
        this.sendChat(`  §e${s.name} §7— ${s.host}:${s.port}`);
      }
    } else {
      const name = args[0];
      const servers = this.serverSwitcher.list();
      const found = servers.find(s => s.name === name);
      if (!found) {
        this.sendChat(`§cServer not found: ${name}`);
        return;
      }
      await this.serverSwitcher.switchTo(name);
      this.sendChat(`§aSwitching to ${name}...`);
    }
  }

  private handleAddServer(args: string[]): void {
    if (args.length < 2) {
      this.sendChat('§cUsage: /proxal addserver <name> <host:port>');
      return;
    }
    const name = args[0];
    const [host, portStr] = args[1].split(':');
    const port = parseInt(portStr ?? '25565', 10) || 25565;
    this.serverSwitcher.add({ name, host, port });
    this.sendChat(`§aAdded server: ${name} (${host}:${port})`);
  }

  private handleRemoveServer(args: string[]): void {
    if (args.length < 1) {
      this.sendChat('§cUsage: /proxal removeserver <name>');
      return;
    }
    this.serverSwitcher.remove(args[0]);
    this.sendChat(`§aRemoved server: ${args[0]}`);
  }

  /** `/proxal plugins [<id> on|off]` */
  private handlePlugins([id, wanted]: string[]): void {
    if (id && (wanted === 'on' || wanted === 'off')) this.switchPlugin(id, wanted === 'on');
    this.showMenu(renderPlugins(this.plugins.list() as never));
  }

  private async handleReload(args: string[]): Promise<void> {
    if (args[0] === 'all') {
      await this.plugins.reloadAll();
      this.sendChat('§aReloaded all plugins.');
    } else if (args[0]) {
      await this.plugins.reload(args[0]);
      this.sendChat(`§aReloaded plugin: ${args[0]}`);
    } else {
      this.sendChat('§cUsage: /proxal reload <plugin|all>');
    }
  }

  private handleDashboard(args: string[]): void {
    if (args[0] === 'logout') {
      this.dashboard?.signOut();
      this.sendChat('§aSigned all your browsers out of the dashboard.');
      return;
    }
    const endpoint = this.proxyCore.getClientEndpoint?.() ?? null;
    if (!this.dashboard || !endpoint) {
      this.sendChat('§cThe dashboard is not available.');
      return;
    }
    const code = this.dashboard.issueCode();
    const local = /^(localhost|127\.|\[::1\])/.test(endpoint);
    this.sendComponents([
      { text: '§7Dashboard: ' },
      {
        text: '§b§n[open in browser]',
        // Behind the #, so that the code never travels as part of a web request.
        clickEvent: { action: 'open_url', value: `http://${endpoint}/#${code}` },
        hoverEvent: { action: 'show_text', value: '§7Signs this computer in' },
      },
      { text: `\n§7On another device, open §f${local ? `http://<address of this computer>:${endpoint.split(':').pop()}` : `http://${endpoint}`}§7 and enter §f${code}` },
      { text: '\n§8The code works once, within 5 minutes.' },
    ]);
  }

  private handleWs(args: string[]): void {
    if (args[0] === 'on') {
      this.wsBroadcaster.enable(this.config.webSocket.port);
      this.sendChat(`§aWebSocket server started on port ${this.config.webSocket.port}`);
    } else if (args[0] === 'off') {
      this.wsBroadcaster.disable();
      this.sendChat('§aWebSocket server stopped.');
    } else {
      this.sendChat('§cUsage: /proxal ws <on|off>');
    }
  }

  /** `/proxal whitelist [add|remove <name>]` */
  private async handleWhitelist([action, name]: string[]): Promise<void> {
    if (!action) {
      this.sendChat(`§6Whitelist: §e${this.whitelist.names().join('§7, §e')}`);
    } else if (action === 'add' && name) {
      await this.whitelist.add(name);
      this.sendChat(`§a${name} is on the whitelist now.`);
    } else if (action === 'remove' && name) {
      this.whitelist.remove(name, this.proxyCore.getUsername?.() ?? null);
      this.sendChat(`§a${name} is no longer on the whitelist.`);
    } else {
      this.sendChat('§cUsage: /proxal whitelist [add|remove <name>]');
    }
  }

  private handleReauth(): void {
    this.proxyCore.triggerReauth();
  }

  private sendComponents(components: ChatComponent[]): void {
    this.proxyCore.sendToClient('chat', {
      message: JSON.stringify(components),
      position: 0,
    });
  }

  sendChat(message: string): void {
    this.proxyCore.sendToClient('chat', {
      message: JSON.stringify({ text: message }),
      position: 0,
    });
  }
}
