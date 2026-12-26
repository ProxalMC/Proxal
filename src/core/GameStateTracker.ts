import { PacketBus } from './PacketBus';
import {
  GameState, PlayerState, InventoryState, EntityState,
  TabListEntry, TeamState, ChunkColumn, InventorySlot,
} from '../types/state';
import { playerInfoAction } from './PlayerInfo';

const { Vec3 } = require('vec3') as { Vec3: new (x: number, y: number, z: number) => Vec3 };
type Vec3 = { x: number; y: number; z: number };

/** prismarine-chunk keys its 1.8 implementation on the major version, not 1.8.9. */
const MC_VERSION_CHUNK = '1.8';

const PrismarineChunk = require('prismarine-chunk')(MC_VERSION_CHUNK) as new () => ChunkColumn;

const CHUNK_LRU_MAX = 512;

const READ_ONLY = { readOnly: true };

/** 4096 block states at two bytes each, then a half-nibble block light array. */
const SECTION_BYTES = 8192 + 2048;
const SECTION_BYTES_WITH_SKY = SECTION_BYTES + 2048;
const BIOME_BYTES = 256;

function countSections(bitMap: number): number {
  let count = 0;
  for (let i = 0; i < 16; i++) if (bitMap & (1 << i)) count++;
  return count;
}

export interface BlockUpdate {
  x: number;
  y: number;
  z: number;
  /** Block id before the update, or null if the chunk was not loaded. */
  oldId: number | null;
  newId: number;
}

/** Dashes and case differ between the tab list and entity spawns. */
export function uuidKey(uuid: string): string {
  return uuid.toLowerCase().replace(/-/g, '');
}

function blankPlayer(): PlayerState {
  return {
    entityId: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, onGround: false,
    health: 20, food: 20, foodSaturation: 5,
    xpBar: 0, xpLevel: 0, xpTotal: 0,
    gameMode: 0, dimension: 0,
  };
}

function blankInventory(): InventoryState {
  return { slots: new Array(45).fill(null), cursorSlot: null, heldItemSlot: 0 };
}

export class GameStateTracker {
  state: GameState = {
    player: blankPlayer(),
    inventory: blankInventory(),
    entities: new Map(),
    tabList: new Map(),
    chunks: new Map(),
    objectives: new Map(),
    scores: new Map(),
    sidebarObjective: '',
    teams: new Map(),
    currentServerName: '',
  };

  // LRU tracking for chunks
  private chunkAccessOrder: string[] = [];

  /**
   * Notified for every single-block world change, with the state that was there
   * before. The anticheat needs the old state to tell a placement (air → solid)
   * apart from a break, and reading it back after the write would be too late.
   */
  private blockUpdateListeners: Array<(u: BlockUpdate) => void> = [];

  /** Forgets everything about the server just left. In place: modules hold on to these maps. */
  reset(): void {
    const s = this.state;
    s.player = blankPlayer();
    s.inventory = blankInventory();
    this.bossBars.clear();
    for (const map of [s.entities, s.tabList, s.chunks, s.objectives, s.scores, s.teams]) map.clear();
    s.sidebarObjective = '';
    this.chunkAccessOrder = [];
  }

  private onPlayerInfo(d: Record<string, unknown>): void {
    // protodef's `mapper` type resolves the action varint to its string name
    // ('add_player', 'update_latency', 'remove_player', ...) when reading —
    // it is never the raw number. The uuid field is also lowercase per the
    // 1.8 schema, not `UUID`.
    const action = playerInfoAction(d['action']);
    const data = d['data'] as Array<Record<string, unknown>>;
    if (typeof action === 'object') {
      this.onPlayerInfoFields(data);
      return;
    }
    /** Names learned here, for entities that spawned before their tab row. */
    const learned = new Map<string, string>();
    for (const entry of data) {
      const uuid = (entry['uuid'] ?? entry['UUID']) as string;
      if (action === 'add_player') {
        learned.set(uuidKey(uuid), entry['name'] as string);
        this.state.tabList.set(uuid, {
          uuid,
          name: entry['name'] as string,
          gameMode: entry['gamemode'] as number,
          ping: entry['ping'] as number,
          displayName: (entry['displayName'] as string | null) ?? null,
          properties: (entry['properties'] as TabListEntry['properties']) ?? [],
        });
      } else if (action === 'update_latency') {
        const existing = this.state.tabList.get(uuid);
        if (existing) existing.ping = entry['ping'] as number;
      } else if (action === 'update_display_name') {
        const existing = this.state.tabList.get(uuid);
        if (existing) existing.displayName = (entry['displayName'] as string | null) ?? null;
      } else if (action === 'remove_player') {
        this.state.tabList.delete(uuid);
      }
    }
    // The order of the two packets is not guaranteed, so a player who spawned
    // before their tab row arrived gets their name here instead.
    if (learned.size > 0) {
      for (const entity of this.state.entities.values()) {
        if (entity.name !== undefined || entity.type !== 'player' || !entity.uuid) continue;
        const name = learned.get(uuidKey(entity.uuid));
        if (name !== undefined) entity.name = name;
      }
    }
  }

  /** From 1.19.3 on: any of the fields at once, and removing is a packet of its own. */
  private onPlayerInfoFields(data: Array<Record<string, unknown>>): void {
    for (const { uuid, player, gamemode, latency, displayName } of data as Array<Record<string, never>>) {
      const known = this.state.tabList.get(uuid) ?? { uuid, name: '', gameMode: 0, ping: 0, displayName: null, properties: [] };
      Object.assign(known, player);
      if (gamemode !== undefined) known.gameMode = gamemode;
      if (latency !== undefined) known.ping = latency;
      if (displayName !== undefined) known.displayName = displayName;
      this.state.tabList.set(uuid, known);
    }
  }

  onBlockUpdate(listener: (u: BlockUpdate) => void): void {
    this.blockUpdateListeners.push(listener);
  }

  /**
   * Whether the client plays 1.8, the only version whose world, entities and
   * scoreboard are followed. The tab list is on all of them.
   */
  is18 = true;
  /** Uuids of the bars on top of the screen, which the client keeps on a new login. */
  readonly bossBars = new Set<string>();

  /** Packet names listened to, recorded by subscribe() for schema checks. */
  readonly subscribedPackets = { s2c: new Set<string>(), c2s: new Set<string>() };

  subscribe(bus: PacketBus): void {
    const s2c = (name: string, handler: (data: Record<string, unknown>) => void) => {
      this.subscribedPackets.s2c.add(name);
      bus.on('s2c', name, (event) => { if (this.is18) handler(event.data as Record<string, unknown>); }, 0, READ_ONLY);
    };
    const later = (name: string, handler: (data: Record<string, unknown>) => void) => {
      bus.on('s2c', name, (event) => { if (!this.is18) handler(event.data as Record<string, unknown>); }, 0, READ_ONLY);
    };

    later('boss_bar', ({ entityUUID, action }) => {
      if (action === 0) this.bossBars.add(entityUUID as string);
      if (action === 1) this.bossBars.delete(entityUUID as string);
    });
    later('player_remove', (d) => {
      for (const uuid of d['players'] as string[]) this.state.tabList.delete(uuid);
    });
    later('player_info', (d) => this.onPlayerInfo(d));

    s2c('login', (d) => {
      this.state.player.entityId = d['entityId'] as number;
      this.state.player.gameMode = d['gameMode'] as number;
      this.state.player.dimension = d['dimension'] as number;
    });

    s2c('position', (d) => {
      const flags = d['flags'] as number ?? 0;
      this.state.player.x = (flags & 0x01) ? this.state.player.x + (d['x'] as number) : (d['x'] as number);
      this.state.player.y = (flags & 0x02) ? this.state.player.y + (d['y'] as number) : (d['y'] as number);
      this.state.player.z = (flags & 0x04) ? this.state.player.z + (d['z'] as number) : (d['z'] as number);
      this.state.player.yaw = (flags & 0x08) ? this.state.player.yaw + (d['yaw'] as number) : (d['yaw'] as number);
      this.state.player.pitch = (flags & 0x10) ? this.state.player.pitch + (d['pitch'] as number) : (d['pitch'] as number);
    });

    // Teleports aside, the player's own position only ever travels upstream.
    for (const name of ['flying', 'position', 'look', 'position_look']) {
      this.subscribedPackets.c2s.add(name);
      bus.on('c2s', name, (event) => {
        if (!this.is18) return;
        const player = this.state.player as unknown as Record<string, unknown>;
        for (const field of ['x', 'y', 'z', 'yaw', 'pitch', 'onGround']) {
          const value = (event.data as Record<string, unknown>)[field];
          if (value !== undefined) player[field] = value;
        }
      }, 0, READ_ONLY);
    }

    s2c('update_health', (d) => {
      this.state.player.health = d['health'] as number;
      this.state.player.food = d['food'] as number;
      this.state.player.foodSaturation = d['foodSaturation'] as number;
    });

    s2c('experience', (d) => {
      this.state.player.xpBar = d['experienceBar'] as number;
      this.state.player.xpLevel = d['level'] as number;
      this.state.player.xpTotal = d['totalExperience'] as number;
    });

    s2c('game_state_change', (d) => {
      if ((d['reason'] as number) === 3) {
        this.state.player.gameMode = d['gameMode'] as number;
      }
    });

    s2c('named_entity_spawn', (d) => {
      const entity: EntityState = {
        entityId: d['entityId'] as number,
        type: 'player',
        typeId: 0,
        x: (d['x'] as number) / 32.0,
        y: (d['y'] as number) / 32.0,
        z: (d['z'] as number) / 32.0,
        yaw: d['yaw'] as number,
        pitch: d['pitch'] as number,
        velocityX: 0, velocityY: 0, velocityZ: 0,
        metadata: new Map(),
        equipment: [],
        uuid: d['playerUUID'] as string,
        // 1.8 dropped the name from this packet — it carries only the uuid, and
        // the tab list is where the client looks the name up. Reading d['name']
        // here yields undefined on every spawn, which is why anything gating on
        // an entity's name saw no players at all.
        name: this.tabName(d['playerUUID'] as string),
      };
      this.state.entities.set(entity.entityId, entity);
    });

    s2c('spawn_entity_living', (d) => {
      const entity: EntityState = {
        entityId: d['entityId'] as number,
        type: 'mob',
        typeId: d['type'] as number,
        x: (d['x'] as number) / 32.0,
        y: (d['y'] as number) / 32.0,
        z: (d['z'] as number) / 32.0,
        yaw: d['yaw'] as number,
        pitch: d['pitch'] as number,
        velocityX: d['velocityX'] as number,
        velocityY: d['velocityY'] as number,
        velocityZ: d['velocityZ'] as number,
        metadata: new Map(),
        equipment: [],
        uuid: d['entityUUID'] as string | undefined,
      };
      this.state.entities.set(entity.entityId, entity);
    });

    s2c('spawn_entity', (d) => {
      // Absent when the object spawns at rest.
      const velocity = d['velocity'] as { x: number; y: number; z: number } | undefined;
      const entity: EntityState = {
        entityId: d['entityId'] as number,
        type: 'object',
        typeId: d['type'] as number,
        x: (d['x'] as number) / 32.0,
        y: (d['y'] as number) / 32.0,
        z: (d['z'] as number) / 32.0,
        yaw: d['yaw'] as number,
        pitch: d['pitch'] as number,
        velocityX: velocity?.x ?? 0,
        velocityY: velocity?.y ?? 0,
        velocityZ: velocity?.z ?? 0,
        metadata: new Map(),
        equipment: [],
      };
      this.state.entities.set(entity.entityId, entity);
    });

    s2c('rel_entity_move', (d) => {
      const entity = this.state.entities.get(d['entityId'] as number);
      if (!entity) return;
      entity.x += (d['dX'] as number) / 32.0;
      entity.y += (d['dY'] as number) / 32.0;
      entity.z += (d['dZ'] as number) / 32.0;
    });

    s2c('entity_move_look', (d) => {
      const entity = this.state.entities.get(d['entityId'] as number);
      if (!entity) return;
      entity.x += (d['dX'] as number) / 32.0;
      entity.y += (d['dY'] as number) / 32.0;
      entity.z += (d['dZ'] as number) / 32.0;
      entity.yaw = d['yaw'] as number;
      entity.pitch = d['pitch'] as number;
    });

    s2c('entity_teleport', (d) => {
      const entity = this.state.entities.get(d['entityId'] as number);
      if (!entity) return;
      entity.x = (d['x'] as number) / 32.0;
      entity.y = (d['y'] as number) / 32.0;
      entity.z = (d['z'] as number) / 32.0;
      entity.yaw = d['yaw'] as number;
      entity.pitch = d['pitch'] as number;
    });

    s2c('entity_destroy', (d) => {
      for (const id of d['entityIds'] as number[]) {
        this.state.entities.delete(id);
      }
    });

    s2c('player_info', (d) => this.onPlayerInfo(d));

    s2c('set_slot', (d) => {
      if ((d['windowId'] as number) !== 0) return;
      const slot = d['slot'] as number;
      const item = d['item'] as InventorySlot | null;
      this.state.inventory.slots[slot] = item;
    });

    s2c('window_items', (d) => {
      if ((d['windowId'] as number) !== 0) return;
      const items = d['items'] as Array<InventorySlot | null>;
      this.state.inventory.slots = items;
    });

    s2c('held_item_slot', (d) => {
      this.state.inventory.heldItemSlot = d['slot'] as number;
    });

    s2c('map_chunk', (d) => {
      const x = d['x'] as number;
      const z = d['z'] as number;
      const groundUp = d['groundUp'] as boolean;
      const bitMap = d['bitMap'] as number;

      // 1.8 has no unload packet: a full chunk with no sections means "forget this one".
      if (groundUp && bitMap === 0) {
        this.dropChunk(x, z);
        return;
      }
      this.loadChunk(x, z, d['chunkData'] as Buffer, bitMap, this.hasSkyLight(), groundUp);
    });

    // Most terrain arrives in bulk on 1.8; without this the world stays almost empty.
    s2c('map_chunk_bulk', (d) => {
      const skyLightSent = d['skyLightSent'] as boolean;
      const columns = d['meta'] as Array<Record<string, unknown>> | undefined;
      const data = d['data'] as Buffer | undefined;
      if (!columns || !data) return;

      const sectionSize = skyLightSent ? SECTION_BYTES_WITH_SKY : SECTION_BYTES;
      let offset = 0;
      for (const column of columns) {
        const bitMap = column['bitMap'] as number;
        const length = countSections(bitMap) * sectionSize + BIOME_BYTES;
        // Bulk columns are always full chunks, biomes included.
        this.loadChunk(
          column['x'] as number,
          column['z'] as number,
          data.slice(offset, offset + length),
          bitMap,
          skyLightSent,
          true,
        );
        offset += length;
      }
    });

    s2c('respawn', (d) => {
      this.state.entities.clear();
      this.state.chunks.clear();
      this.chunkAccessOrder = [];
      this.state.player.dimension = d['dimension'] as number;
    });

    s2c('scoreboard_objective', (d) => {
      const action = d['action'] as number;
      // 0 creates, 2 changes the title.
      if (action === 0 || action === 2) {
        this.state.objectives.set(d['name'] as string, {
          name: d['name'] as string,
          displayName: d['displayText'] as string,
          type: d['type'] as string,
        });
      } else if (action === 1) {
        const name = d['name'] as string;
        this.state.objectives.delete(name);
        this.state.scores.delete(name);
        if (this.state.sidebarObjective === name) this.state.sidebarObjective = '';
      }
    });

    // Position 1 is the sidebar; the other slots (list, below-name) are ignored.
    s2c('scoreboard_display_objective', (d) => {
      if ((d['position'] as number) !== 1) return;
      this.state.sidebarObjective = (d['name'] as string) ?? '';
    });

    s2c('scoreboard_score', (d) => {
      const objective = d['scoreName'] as string;
      const entry = d['itemName'] as string;
      // Action 1 removes the entry; on 1.8 the objective may then be empty,
      // which the vanilla client reads as "remove this entry everywhere".
      if ((d['action'] as number) === 1) {
        if (objective) {
          this.state.scores.get(objective)?.delete(entry);
        } else {
          for (const scores of this.state.scores.values()) scores.delete(entry);
        }
        return;
      }
      let scores = this.state.scores.get(objective);
      if (!scores) {
        scores = new Map();
        this.state.scores.set(objective, scores);
      }
      scores.set(entry, d['value'] as number);
    });

    s2c('scoreboard_team', (d) => {
      const teamName = d['team'] as string;
      const action = d['mode'] as number;
      if (action === 0) {
        // Create team
        this.state.teams.set(teamName, {
          name: teamName,
          displayName: d['name'] as string,
          prefix: d['prefix'] as string,
          suffix: d['suffix'] as string,
          friendlyFire: d['friendlyFire'] as number,
          nameTagVisibility: d['nameTagVisibility'] as string,
          color: d['color'] as number,
          members: new Set((d['players'] as string[]) ?? []),
        });
      } else if (action === 2) {
        // Update team info. Hypixel creates BedWars teams with an empty
        // prefix and only sends the real (prefix-encoded) colour in a later
        // update, so this must be applied or the team stays colourless.
        const team = this.state.teams.get(teamName);
        if (team) {
          team.displayName = d['name'] as string;
          team.prefix = d['prefix'] as string;
          team.suffix = d['suffix'] as string;
          team.friendlyFire = d['friendlyFire'] as number;
          team.nameTagVisibility = d['nameTagVisibility'] as string;
          team.color = d['color'] as number;
        }
      } else if (action === 3) {
        // Add players
        const team = this.state.teams.get(teamName);
        if (team) {
          for (const p of (d['players'] as string[])) team.members.add(p);
        }
      } else if (action === 4) {
        // Remove players
        const team = this.state.teams.get(teamName);
        if (team) {
          for (const p of (d['players'] as string[])) team.members.delete(p);
        }
      } else if (action === 1) {
        this.state.teams.delete(teamName);
      }
    });

    s2c('block_change', (d) => {
      const loc = d['location'] as { x: number; y: number; z: number } | undefined;
      if (!loc) return;
      // 1.8 sends the packed block state (id << 4 | meta) in `type`.
      const state = d['type'] as number;
      this.applyBlockUpdate(loc.x, loc.y, loc.z, state >> 4, state & 0xF);
    });

    s2c('multi_block_change', (d) => {
      const chunkX = d['chunkX'] as number;
      const chunkZ = d['chunkZ'] as number;
      const records = d['records'] as Array<Record<string, unknown>> | undefined;
      if (!records) return;
      for (const record of records) {
        // horizontalPos packs the chunk-local x and z into one byte, one nibble each.
        const horizontal = record['horizontalPos'] as number;
        const x = chunkX * 16 + ((horizontal >> 4) & 0xF);
        const z = chunkZ * 16 + (horizontal & 0xF);
        const y = record['y'] as number;
        const state = record['blockId'] as number;
        this.applyBlockUpdate(x, y, z, state >> 4, state & 0xF);
      }
    });

    s2c('entity_equipment', (d) => {
      const entity = this.state.entities.get(d['entityId'] as number);
      if (!entity) return;
      const slot = d['slot'] as number;
      while (entity.equipment.length <= slot) entity.equipment.push(null);
      entity.equipment[slot] = d['item'] as InventorySlot | null;
    });
  }

  /**
   * The name the tab list holds for a uuid, or undefined while it holds none.
   *
   * The direct lookup covers the common case, where both packets spell the uuid
   * the same way; the scan behind it keeps a spawn matching its row when they
   * disagree on dashes or case.
   */
  private tabName(uuid: string | undefined): string | undefined {
    if (!uuid) return undefined;
    const direct = this.state.tabList.get(uuid);
    if (direct) return direct.name;
    const key = uuidKey(uuid);
    for (const entry of this.state.tabList.values()) {
      if (uuidKey(entry.uuid) === key) return entry.name;
    }
    return undefined;
  }

  /**
   * The sidebar as the client renders it, highest score first. A 1.8 server
   * writes each line as a scoreboard entry whose visible text is the entry
   * name wrapped in the prefix and suffix of the scoreboard team it was put
   * on — Hypixel puts everything that changes into those, so the entry name
   * alone is usually a meaningless colour-code stub.
   */
  getSidebarLines(): string[] {
    const scores = this.state.scores.get(this.state.sidebarObjective);
    if (!scores) return [];

    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([entry]) => {
        const team = this.teamOf(entry);
        if (!team) return entry;
        return `${team.prefix ?? ''}${entry}${team.suffix ?? ''}`;
      });
  }

  private teamOf(member: string): TeamState | undefined {
    for (const team of this.state.teams.values()) {
      if (team.members.has(member)) return team;
    }
    return undefined;
  }

  private hasSkyLight(): boolean {
    // Only the overworld carries a sky light array in the chunk payload.
    return this.state.player.dimension === 0;
  }

  private chunkKey(chunkX: number, chunkZ: number): string {
    return `${chunkX}:${chunkZ}`;
  }

  private dropChunk(chunkX: number, chunkZ: number): void {
    const key = this.chunkKey(chunkX, chunkZ);
    this.state.chunks.delete(key);
    const idx = this.chunkAccessOrder.indexOf(key);
    if (idx !== -1) this.chunkAccessOrder.splice(idx, 1);
  }

  private loadChunk(
    chunkX: number,
    chunkZ: number,
    data: Buffer,
    bitMap: number,
    skyLightSent: boolean,
    groundUp: boolean,
  ): void {
    const key = this.chunkKey(chunkX, chunkZ);
    // A partial update patches sections into the column already held.
    let column = groundUp ? undefined : this.state.chunks.get(key);
    if (!column) column = new PrismarineChunk() as ChunkColumn;

    try {
      column.load(data, bitMap, skyLightSent, groundUp);
    } catch {
      // A payload we cannot decode would leave a half-written column behind,
      // and a wrong world is worse than a missing one for anything reading it.
      this.dropChunk(chunkX, chunkZ);
      return;
    }

    this.state.chunks.set(key, column);

    const lruIdx = this.chunkAccessOrder.indexOf(key);
    if (lruIdx !== -1) this.chunkAccessOrder.splice(lruIdx, 1);
    this.chunkAccessOrder.push(key);

    while (this.chunkAccessOrder.length > CHUNK_LRU_MAX) {
      const evicted = this.chunkAccessOrder.shift()!;
      this.state.chunks.delete(evicted);
    }
  }

  /** Write a block into the loaded world and notify listeners of the transition. */
  private applyBlockUpdate(wx: number, wy: number, wz: number, id: number, meta: number): void {
    const before = this.getBlock(wx, wy, wz);
    this.setBlock(wx, wy, wz, id, meta);
    if (this.blockUpdateListeners.length === 0) return;
    const update: BlockUpdate = { x: wx, y: wy, z: wz, oldId: before ? before.id : null, newId: id };
    for (const listener of this.blockUpdateListeners) listener(update);
  }

  /** Chunk-local coordinates for a world position, as prismarine-chunk expects them. */
  private localPos(wx: number, wy: number, wz: number): Vec3 {
    return new Vec3(((wx % 16) + 16) % 16, wy, ((wz % 16) + 16) % 16);
  }

  private columnAt(wx: number, wz: number): ChunkColumn | undefined {
    return this.state.chunks.get(this.chunkKey(Math.floor(wx / 16), Math.floor(wz / 16)));
  }

  /** No-op when the containing chunk was never received. */
  setBlock(wx: number, wy: number, wz: number, id: number, meta: number): void {
    if (wy < 0 || wy > 255) return;
    const column = this.columnAt(wx, wz);
    if (!column) return;
    const pos = this.localPos(wx, wy, wz);
    column.setBlockType(pos, id);
    column.setBlockData(pos, meta);
  }

  /** Null when the containing chunk is not loaded, which means unknown rather than air. */
  getBlock(wx: number, wy: number, wz: number): { id: number; meta: number } | null {
    if (wy < 0 || wy > 255) return null;
    const column = this.columnAt(wx, wz);
    if (!column) return null;
    const pos = this.localPos(wx, wy, wz);
    return { id: column.getBlockType(pos), meta: column.getBlockData(pos) };
  }
}
