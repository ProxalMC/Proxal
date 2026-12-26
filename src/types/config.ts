import { OutgoingThrottleConfig } from '../core/OutgoingThrottle';

export interface ServerEntry {
  name: string;
  host: string;
  port: number;
}

/** What Proxal remembers about a plugin. Its own settings are in a file of their own. */
export interface PluginState {
  enabled: boolean;
  /** Why Proxal switched it off, if it was not the player. */
  stoppedBecause?: string;
}

export interface ProxalConfig {
  listenPort: number;
  listenHost: string;
  defaultServer: string;
  servers: ServerEntry[];
  /** `{server}` becomes the default server's name. */
  motd: string;
  maxPlayers: number;
  favicon: string | null;
  onlineCount: 'real' | 'zero' | number;
  webSocket: {
    enabled: boolean;
    port: number;
  };
  auth: {
    username: string;
    offline: boolean;
  };
  pluginDir: string;
  plugins: Record<string, PluginState>;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  unsafeMode: boolean;
  reconnect: {
    enabled: boolean;
    maxAttempts: number;
    initialDelayMs: number;
  };
  chat: {
    prefix: string;
    color: string;
  };
  /** Pacing for the commands Proxal sends upstream itself. See OutgoingThrottle. */
  outgoing: OutgoingThrottleConfig;
}

export const DEFAULT_CONFIG: ProxalConfig = {
  listenPort: 25565,
  listenHost: '0.0.0.0',
  defaultServer: 'hypixel',
  servers: [
    { name: 'hypixel', host: 'mc.hypixel.net', port: 25565 },
  ],
  motd: '§f§lProxal\n§b→ §7{server}',
  maxPlayers: 1,
  favicon: null,
  onlineCount: 'real',
  webSocket: {
    enabled: false,
    port: 8080,
  },
  auth: {
    username: 'Player',
    offline: false,
  },
  pluginDir: 'plugins',
  plugins: {},
  logLevel: 'info',
  unsafeMode: false,
  reconnect: {
    enabled: true,
    maxAttempts: 5,
    initialDelayMs: 2000,
  },
  chat: {
    prefix: '[Proxal]',
    color: '§7',
  },
  // Hypixel starts answering "You are sending commands too fast" at roughly
  // two commands a second, and treats a sustained burst well past that as
  // spam. Just under one per second with a pair allowed back to back leaves
  // room for Proxal's own traffic on top of whatever the player is typing.
  outgoing: {
    enabled: true,
    minGapMs: 900,
    jitterMs: 250,
    burst: 2,
    dedupeWindowMs: 2500,
    maxQueue: 12,
  },
};
