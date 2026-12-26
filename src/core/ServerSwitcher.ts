import { ProxalConfig, ServerEntry } from '../types/config';
import { ConfigManager } from '../config/ConfigManager';
import { ConnectAbandonedError, ProxyCore } from './ProxyCore';
import { GameStateTracker } from './GameStateTracker';
import { ProxyEvent } from '../types/events';

export class ServerSwitcher {
  private config: ProxalConfig;
  private configManager: ConfigManager;
  private proxyCore: ProxyCore;
  private stateTracker: GameStateTracker;
  private isSwitching = false;

  constructor(
    config: ProxalConfig,
    configManager: ConfigManager,
    proxyCore: ProxyCore,
    stateTracker: GameStateTracker,
  ) {
    this.config = config;
    this.configManager = configManager;
    this.proxyCore = proxyCore;
    this.stateTracker = stateTracker;
  }

  list(): ServerEntry[] {
    return this.config.servers;
  }

  add(entry: ServerEntry): void {
    const existing = this.config.servers.find(s => s.name === entry.name);
    if (existing) throw new Error(`Server '${entry.name}' already exists`);
    this.config.servers.push(entry);
    this.configManager.save(this.config);
  }

  remove(name: string): void {
    this.config.servers = this.config.servers.filter(s => s.name !== name);
    this.configManager.save(this.config);
  }

  async switchTo(name: string): Promise<void> {
    const entry = this.config.servers.find(s => s.name === name);
    if (!entry) throw new Error(`Server '${name}' not found`);

    if (this.isSwitching) throw new Error('Already switching servers');
    this.isSwitching = true;

    try {
      this.proxyCore.pauseBridging();
      if (this.proxyCore.dialect.is18) this.flushWorld();

      const previousServer = this.stateTracker.state.currentServerName;

      this.proxyCore.disconnectUpstream();
      await this.proxyCore.connectUpstream(entry);

      this.stateTracker.state.currentServerName = name;
      this.proxyCore.emit('proxyEvent', {
        type: 'serverSwitch',
        from: previousServer,
        to: name,
      } as ProxyEvent);
    } catch (err) {
      if (!(err instanceof ConnectAbandonedError)) this.proxyCore.returnToLastServer();
      throw err;
    } finally {
      this.isSwitching = false;
    }
  }

  /** The other versions get this behind the login, see Dialect.respawnsAfter. */
  private flushWorld(): void {
    const currentDimension = this.stateTracker.state.player.dimension;
    const fakeDim = currentDimension === 0 ? 1 : 0;

    // Send fake respawn to flush client world state
    this.proxyCore.sendToClient('respawn', {
      dimension: fakeDim,
      difficulty: 1,
      gameMode: this.stateTracker.state.player.gameMode,
      levelType: 'default',
    });

    // Send real respawn
    this.proxyCore.sendToClient('respawn', {
      dimension: currentDimension,
      difficulty: 1,
      gameMode: this.stateTracker.state.player.gameMode,
      levelType: 'default',
    });
  }
}
