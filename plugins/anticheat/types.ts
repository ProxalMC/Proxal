export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CheckConfig {
  enabled: boolean;
  vl: number;
  cooldownMs: number;
  alertBuffer: number;
  autoWdr: boolean;
  /** Also run this check against the proxy user, not only observed players. */
  runCheckOnSelf?: boolean;
  /** FastPlaceA only: placements per second above which the rate is inhuman. */
  maxPlacesPerSecond?: number;
}

export interface AnticheatConfig {
  gracePeriodMs: number;
  rateLimit: { enabled: boolean; maxAlerts: number; timeWindowMs: number };
  autoWdr: { enabled: boolean; maxPerPlayerPerSession: number };
  checks: Record<string, CheckConfig>;
}

export interface AcPlayer {
  uuid: string;
  username: string;
  entityId: number;
  isSelf: boolean;

  pos: Vec3;
  lastPos: Vec3;
  yaw: number;
  pitch: number;
  lastYaw: number | null;
  lastPitch: number | null;
  lastTeleportTime: number;
  gameMode: number;
  /** Placement times, newest last, trimmed to the rate window by FastPlaceA. */
  placeTimestamps: number[];

  violations: Record<string, number>;
  lastAlerts: Record<string, number>;
  alertCountInWindow: number;
  alertWindowStartTime: number;
}

export type CheckTrigger = 'move' | 'animation' | 'blockPlace' | 'playerInfo';

export interface CheckContext {
  player: AcPlayer;
  players: Map<string, AcPlayer>;
  config: CheckConfig;
  now: number;
  /** Present only for the 'playerInfo' trigger: the game mode the update announces. */
  newGameMode?: number;
  /** Present only for the 'blockPlace' trigger: where the new block went. */
  placedBlock?: {
    x: number;
    y: number;
    z: number;
    /**
     * The exact point on the clicked face, available only for the proxy user —
     * their own block_place packet carries the cursor position. Observed players
     * are reconstructed from the world instead.
     */
    hit?: Vec3;
  };
  getBlock(x: number, y: number, z: number): { id: number; meta: number } | null;
}

export interface CheckDef {
  name: string;
  trigger: CheckTrigger;
  /** Check runs against the proxy user rather than remote players. */
  selfOnly?: boolean;
  /** Positive = add violations, negative = decay, 0 = neutral. */
  run(ctx: CheckContext): number;
}
