export interface PlayerState {
  entityId: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  onGround: boolean;
  health: number;
  food: number;
  foodSaturation: number;
  xpBar: number;
  xpLevel: number;
  xpTotal: number;
  gameMode: number;
  dimension: number;
}

export interface InventorySlot {
  blockId: number;
  itemCount: number;
  itemDamage: number;
  nbtData: Buffer | null;
}

export interface InventoryState {
  slots: (InventorySlot | null)[];
  cursorSlot: InventorySlot | null;
  heldItemSlot: number;
}

export interface EntityState {
  entityId: number;
  type: 'player' | 'mob' | 'object' | 'other';
  typeId: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  velocityX: number;
  velocityY: number;
  velocityZ: number;
  metadata: Map<number, unknown>;
  equipment: (InventorySlot | null)[];
  uuid?: string;
  name?: string;
}

export interface TabListEntry {
  uuid: string;
  name: string;
  gameMode: number;
  ping: number;
  displayName: string | null;
  properties: Array<{ name: string; value: string; signature?: string }>;
}

export interface TeamState {
  name: string;
  displayName: string;
  prefix: string;
  suffix: string;
  friendlyFire: number;
  nameTagVisibility: string;
  color: number;
  members: Set<string>;
}

/**
 * A loaded chunk column, backed by prismarine-chunk's 1.8 implementation.
 *
 * Only the accessors used here are declared. The wire format — 8192 bytes of
 * little-endian block states for every section, then all block light, then all
 * sky light, then biomes — is fiddly enough that decoding it by hand is not
 * worth the bugs, so parsing is left to the library.
 */
export interface ChunkColumn {
  load(data: Buffer, bitMap: number, skyLightSent: boolean, groundUp: boolean): void;
  getBlockType(pos: { x: number; y: number; z: number }): number;
  getBlockData(pos: { x: number; y: number; z: number }): number;
  setBlockType(pos: { x: number; y: number; z: number }, id: number): void;
  setBlockData(pos: { x: number; y: number; z: number }, meta: number): void;
}

export interface ScoreboardObjective {
  name: string;
  displayName: string;
  type: string;
}

export interface GameState {
  player: PlayerState;
  inventory: InventoryState;
  entities: Map<number, EntityState>;
  tabList: Map<string, TabListEntry>;
  chunks: Map<string, ChunkColumn>;
  objectives: Map<string, ScoreboardObjective>;
  /** Objective name → its entries and their scores. */
  scores: Map<string, Map<string, number>>;
  /** Objective name shown in the sidebar slot, or '' while none is. */
  sidebarObjective: string;
  teams: Map<string, TeamState>;
  currentServerName: string;
}
