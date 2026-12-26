import type { AcPlayer } from './types';

export const SELF_UUID = 'self';

export function createAcPlayer(
  uuid: string,
  username: string,
  entityId: number,
  isSelf = false,
): AcPlayer {
  return {
    uuid,
    username,
    entityId,
    isSelf,

    pos: { x: 0, y: 0, z: 0 },
    lastPos: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    lastYaw: null,
    lastPitch: null,
    lastTeleportTime: 0,
    gameMode: -1,
    placeTimestamps: [],

    violations: {},
    lastAlerts: {},
    alertCountInWindow: 0,
    alertWindowStartTime: 0,
  };
}

export class AcTracker {
  readonly players: Map<string, AcPlayer> = new Map();
  readonly byEntityId: Map<number, AcPlayer> = new Map();
  /**
   * 1.8 spawn packets carry no player name — only a UUID. Names arrive through
   * the tab list (player_info), often before the entity spawns, so they are kept
   * here and applied whenever a player object shows up.
   */
  readonly nameByUuid: Map<string, string> = new Map();

  /** Real player UUIDs are version 4; many server NPCs use version 2. */
  static isValidPlayerUuid(uuid: unknown): boolean {
    return typeof uuid === 'string' && uuid.length === 36 && uuid[14] === '4';
  }

  getOrCreate(uuid: string, username: string, entityId: number, isSelf = false): AcPlayer | null {
    if (!isSelf && !AcTracker.isValidPlayerUuid(uuid)) return null;

    const known = username || this.nameByUuid.get(uuid) || '';

    let player = this.players.get(uuid);
    if (!player) {
      player = createAcPlayer(uuid, known || 'Unknown', entityId, isSelf);
      this.players.set(uuid, player);
    }

    if (known) player.username = known;

    if (entityId >= 0 && player.entityId !== entityId) {
      this.byEntityId.delete(player.entityId);
      player.entityId = entityId;
    }
    if (player.entityId >= 0) {
      this.byEntityId.set(player.entityId, player);
    }
    return player;
  }

  /** Record a tab-list name, updating the tracked player if it already exists. */
  setName(uuid: string, name: string): void {
    if (!name) return;
    this.nameByUuid.set(uuid, name);
    const player = this.players.get(uuid);
    if (player) player.username = name;
  }

  forgetName(uuid: string): void {
    this.nameByUuid.delete(uuid);
  }

  byEntity(entityId: number): AcPlayer | undefined {
    return this.byEntityId.get(entityId);
  }

  /** A null rotation leaves the last one as it is. */
  updatePosition(p: AcPlayer, x: number, y: number, z: number, yaw: number | null, pitch: number | null): void {
    p.lastPos = p.pos;
    p.pos = { x, y, z };

    if (yaw !== null) {
      p.lastYaw = p.yaw;
      p.yaw = yaw;
    }
    if (pitch !== null) {
      p.lastPitch = p.pitch;
      p.pitch = pitch;
    }
  }

  removeByEntityId(entityId: number): void {
    const player = this.byEntityId.get(entityId);
    if (!player) return;
    this.byEntityId.delete(entityId);
    this.players.delete(player.uuid);
  }

  removeByUuid(uuid: string): void {
    const player = this.players.get(uuid);
    if (!player) return;
    this.players.delete(uuid);
    this.byEntityId.delete(player.entityId);
  }

  clear(): void {
    this.players.clear();
    this.byEntityId.clear();
  }

  /**
   * For a respawn, which empties the world but leaves the proxy user in it under
   * the same entity id. Without their entry, blocks they place would be put down
   * to whichever opponent stands nearest.
   */
  clearOthers(): void {
    const self = this.players.get(SELF_UUID);
    this.clear();
    if (!self) return;
    this.players.set(SELF_UUID, self);
    this.byEntityId.set(self.entityId, self);
  }
}
