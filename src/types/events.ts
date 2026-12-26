export type PacketDirection = 'c2s' | 's2c';

export interface PacketEvent<T = Record<string, unknown>> {
  direction: PacketDirection;
  name: string;
  data: T;
  cancelled: boolean;
  readonly canModify: boolean;
  cancel(): void;
}

export type PacketHandler<T = Record<string, unknown>> = (event: PacketEvent<T>) => void | Promise<void>;

export type ProxyEvent =
  | { type: 'connect'; clientAddress: string }
  | { type: 'disconnect'; reason: string }
  | { type: 'serverSwitch'; from: string; to: string }
  /** Ahead of every connection to a server, also of a reconnect to the same one. */
  | { type: 'connecting'; server: string; host: string }
  /** `message` is flattened to legacy §-codes; `position` is 0/1/2 for s2c. */
  | { type: 'chat'; direction: PacketDirection; message: string; position?: number }
  | { type: 'packet'; direction: PacketDirection; name: string; data: unknown }
  | { type: 'pluginReload'; pluginName: string }
  | { type: 'authRequired'; userCode: string; verificationUri: string }
  | { type: 'authComplete'; username: string };
