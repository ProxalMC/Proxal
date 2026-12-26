import * as crypto from 'crypto';
import { ProxalConfig } from '../types/config';

export interface McSession {
  accessToken: string;
  selectedProfile: {
    id: string;
    name: string;
  };
}

export class AuthManager {
  private config: ProxalConfig;
  private proxalDir: string;

  constructor(config: ProxalConfig, proxalDir: string) {
    this.config = config;
    this.proxalDir = proxalDir;
  }

  async getSession(): Promise<McSession> {
    if (this.config.auth.offline) {
      return this._offlineSession();
    }
    throw new Error('[Proxal] getSession() called in online mode — use mc.createClient directly');
  }

  private _offlineSession(): McSession {
    const uuid = crypto.randomUUID();
    return {
      accessToken: 'proxal-offline',
      selectedProfile: {
        id: uuid,
        name: this.config.auth.username,
      },
    };
  }
}
