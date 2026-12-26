import { describe, it, expect, beforeEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { GameStateTracker } from '../src/core/GameStateTracker';
import { UNSAFE_PACKETS } from '../src/constants';

let bus: PacketBus;
let tracker: GameStateTracker;

beforeEach(() => {
  bus = new PacketBus(false);
  tracker = new GameStateTracker();
  tracker.subscribe(bus);
});

async function dispatch(direction: 's2c' | 'c2s', name: string, data: Record<string, unknown>) {
  const event = bus.createEvent(direction, name, data);
  await bus.dispatch(event);
}

const PrismarineChunk = require('prismarine-chunk')('1.8');
const { Vec3 } = require('vec3');

interface TestChunk {
  setBlockType(pos: unknown, id: number): void;
  setBlockData(pos: unknown, meta: number): void;
  dump(): Buffer;
}

/** A real 1.8 chunk payload, so the parser is exercised rather than bypassed. */
function chunkData(fill?: (put: (x: number, y: number, z: number, id: number, meta?: number) => void) => void): Buffer {
  const chunk: TestChunk = new PrismarineChunk();
  fill?.((x, y, z, id, meta = 0) => {
    chunk.setBlockType(new Vec3(x, y, z), id);
    chunk.setBlockData(new Vec3(x, y, z), meta);
  });
  return chunk.dump();
}

const emptyChunkData = () => chunkData();

describe('GameStateTracker', () => {
  it('login: sets entityId, gameMode, dimension', async () => {
    await dispatch('s2c', 'login', { entityId: 42, gameMode: 1, dimension: -1, difficulty: 2, maxPlayers: 20, levelType: 'default', reducedDebugInfo: false });
    expect(tracker.state.player.entityId).toBe(42);
    expect(tracker.state.player.gameMode).toBe(1);
    expect(tracker.state.player.dimension).toBe(-1);
  });

  it('position s2c with flags=0 (absolute): sets x/y/z/yaw/pitch exactly', async () => {
    await dispatch('s2c', 'position', { x: 100.5, y: 64.0, z: -200.5, yaw: 90, pitch: 45, flags: 0 });
    expect(tracker.state.player.x).toBe(100.5);
    expect(tracker.state.player.y).toBe(64.0);
    expect(tracker.state.player.z).toBe(-200.5);
    expect(tracker.state.player.yaw).toBe(90);
    expect(tracker.state.player.pitch).toBe(45);
  });

  it('position s2c with flags=0x07 (x/y/z relative): adds deltas to existing', async () => {
    tracker.state.player.x = 10;
    tracker.state.player.y = 60;
    tracker.state.player.z = 20;
    await dispatch('s2c', 'position', { x: 5, y: 2, z: -3, yaw: 0, pitch: 0, flags: 0x07 });
    expect(tracker.state.player.x).toBeCloseTo(15);
    expect(tracker.state.player.y).toBeCloseTo(62);
    expect(tracker.state.player.z).toBeCloseTo(17);
  });

  it('update_health: sets health, food, foodSaturation', async () => {
    await dispatch('s2c', 'update_health', { health: 15.5, food: 18, foodSaturation: 3.5 });
    expect(tracker.state.player.health).toBe(15.5);
    expect(tracker.state.player.food).toBe(18);
    expect(tracker.state.player.foodSaturation).toBe(3.5);
  });

  it('experience: sets xpBar, xpLevel, xpTotal', async () => {
    await dispatch('s2c', 'experience', { experienceBar: 0.75, level: 10, totalExperience: 500 });
    expect(tracker.state.player.xpBar).toBe(0.75);
    expect(tracker.state.player.xpLevel).toBe(10);
    expect(tracker.state.player.xpTotal).toBe(500);
  });

  it('game_state_change reason=3: updates gameMode', async () => {
    await dispatch('s2c', 'game_state_change', { reason: 3, gameMode: 2 });
    expect(tracker.state.player.gameMode).toBe(2);
  });

  it('named_entity_spawn: entity added to entities map with decoded coords', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 100, playerUUID: 'abc-uuid',
      x: 32 * 32, y: 64 * 32, z: -16 * 32,
      yaw: 0, pitch: 0, currentItem: 0, metadata: [],
    });
    const entity = tracker.state.entities.get(100);
    expect(entity).toBeDefined();
    expect(entity!.type).toBe('player');
    expect(entity!.x).toBeCloseTo(32);
    expect(entity!.y).toBeCloseTo(64);
    expect(entity!.z).toBeCloseTo(-16);
    expect(entity!.uuid).toBe('abc-uuid');
  });

  // 1.8's spawn packet carries no name — the tab list is where the client
  // looks one up, so the tracker has to do the same.
  it('named_entity_spawn: the name comes from the tab list, not the packet', async () => {
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: 'abc-uuid', name: 'Player1', gamemode: 0, ping: 12, properties: [] }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 100, playerUUID: 'abc-uuid',
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, currentItem: 0, metadata: [],
    });

    expect(tracker.state.entities.get(100)!.name).toBe('Player1');
  });

  it('named_entity_spawn: a player who spawns before their tab row is named once it arrives', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 100, playerUUID: 'ABC-UUID',
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0, currentItem: 0, metadata: [],
    });
    expect(tracker.state.entities.get(100)!.name).toBeUndefined();

    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: 'abc-uuid', name: 'Player1', gamemode: 0, ping: 12, properties: [] }],
    });

    expect(tracker.state.entities.get(100)!.name).toBe('Player1');
  });

  it('spawn_entity_living: entity added with correct type and decoded coords', async () => {
    await dispatch('s2c', 'spawn_entity_living', {
      entityId: 200, entityUUID: 'mob-uuid', type: 50, // creeper
      x: 10 * 32, y: 62 * 32, z: 5 * 32,
      yaw: 0, pitch: 0, headPitch: 0,
      velocityX: 0, velocityY: 0, velocityZ: 0, metadata: [],
    });
    const entity = tracker.state.entities.get(200);
    expect(entity).toBeDefined();
    expect(entity!.type).toBe('mob');
    expect(entity!.typeId).toBe(50);
    expect(entity!.x).toBeCloseTo(10);
  });

  it('rel_entity_move: entity x/y/z incremented by delta/32', async () => {
    // First spawn the entity
    tracker.state.entities.set(400, {
      entityId: 400, type: 'mob', typeId: 50,
      x: 10, y: 60, z: 5,
      yaw: 0, pitch: 0,
      velocityX: 0, velocityY: 0, velocityZ: 0,
      metadata: new Map(), equipment: [],
    });
    await dispatch('s2c', 'rel_entity_move', { entityId: 400, dX: 32, dY: 0, dZ: -16 });
    const entity = tracker.state.entities.get(400);
    expect(entity!.x).toBeCloseTo(11);
    expect(entity!.y).toBeCloseTo(60);
    expect(entity!.z).toBeCloseTo(4.5);
  });

  it('entity_move_look: position and rotation both updated', async () => {
    tracker.state.entities.set(401, {
      entityId: 401, type: 'mob', typeId: 50,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
      velocityX: 0, velocityY: 0, velocityZ: 0,
      metadata: new Map(), equipment: [],
    });
    await dispatch('s2c', 'entity_move_look', { entityId: 401, dX: 64, dY: 32, dZ: 0, yaw: 128, pitch: 64 });
    const entity = tracker.state.entities.get(401);
    expect(entity!.x).toBeCloseTo(2);
    expect(entity!.y).toBeCloseTo(1);
    expect(entity!.yaw).toBe(128);
    expect(entity!.pitch).toBe(64);
  });

  it('entity_teleport: entity position set to absolute fixed-point coords', async () => {
    tracker.state.entities.set(402, {
      entityId: 402, type: 'mob', typeId: 50,
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
      velocityX: 0, velocityY: 0, velocityZ: 0,
      metadata: new Map(), equipment: [],
    });
    await dispatch('s2c', 'entity_teleport', { entityId: 402, x: 100 * 32, y: 64 * 32, z: -50 * 32, yaw: 90, pitch: 0 });
    const entity = tracker.state.entities.get(402);
    expect(entity!.x).toBeCloseTo(100);
    expect(entity!.y).toBeCloseTo(64);
    expect(entity!.z).toBeCloseTo(-50);
  });

  it('entity_destroy: listed entity IDs removed from map', async () => {
    tracker.state.entities.set(500, { entityId: 500, type: 'mob', typeId: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, velocityX: 0, velocityY: 0, velocityZ: 0, metadata: new Map(), equipment: [] });
    tracker.state.entities.set(501, { entityId: 501, type: 'mob', typeId: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, velocityX: 0, velocityY: 0, velocityZ: 0, metadata: new Map(), equipment: [] });
    await dispatch('s2c', 'entity_destroy', { entityIds: [500, 501] });
    expect(tracker.state.entities.has(500)).toBe(false);
    expect(tracker.state.entities.has(501)).toBe(false);
  });

  it('player_info action=0 (add): new TabListEntry created', async () => {
    await dispatch('s2c', 'player_info', {
      action: 0,
      data: [{
        UUID: 'player-uuid-1', name: 'TestPlayer',
        properties: [], gamemode: 0, ping: 50, displayName: null,
      }],
    });
    const entry = tracker.state.tabList.get('player-uuid-1');
    expect(entry).toBeDefined();
    expect(entry!.name).toBe('TestPlayer');
    expect(entry!.ping).toBe(50);
  });

  it('player_info action=4 (remove): entry deleted from tabList', async () => {
    tracker.state.tabList.set('player-uuid-2', { uuid: 'player-uuid-2', name: 'Gone', gameMode: 0, ping: 20, displayName: null, properties: [] });
    await dispatch('s2c', 'player_info', { action: 4, data: [{ UUID: 'player-uuid-2' }] });
    expect(tracker.state.tabList.has('player-uuid-2')).toBe(false);
  });

  it('player_info action=2 (update latency): ping updated on existing entry', async () => {
    tracker.state.tabList.set('player-uuid-3', { uuid: 'player-uuid-3', name: 'Lagging', gameMode: 0, ping: 20, displayName: null, properties: [] });
    await dispatch('s2c', 'player_info', { action: 2, data: [{ UUID: 'player-uuid-3', ping: 999 }] });
    expect(tracker.state.tabList.get('player-uuid-3')!.ping).toBe(999);
  });

  // The tests above use the numeric action / uppercase UUID shorthand to
  // cover the tolerant fallback. Real packets never look like that: protodef's
  // `mapper` type resolves the action to its string name when reading, and
  // the uuid field is lowercase. tabList went unpopulated in production for
  // this exact reason until these were handled too.
  it('player_info with the real wire format (string action, lowercase uuid): entry is still added', async () => {
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{
        uuid: 'player-uuid-4', name: 'RealFormat',
        properties: [], gamemode: 0, ping: 30, displayName: null,
      }],
    });
    const entry = tracker.state.tabList.get('player-uuid-4');
    expect(entry).toBeDefined();
    expect(entry!.name).toBe('RealFormat');
  });

  it('player_info with the real wire format: remove_player deletes the entry', async () => {
    tracker.state.tabList.set('player-uuid-5', { uuid: 'player-uuid-5', name: 'Leaving', gameMode: 0, ping: 20, displayName: null, properties: [] });
    await dispatch('s2c', 'player_info', { action: 'remove_player', data: [{ uuid: 'player-uuid-5' }] });
    expect(tracker.state.tabList.has('player-uuid-5')).toBe(false);
  });

  it('player_info with the real wire format: update_latency updates ping', async () => {
    tracker.state.tabList.set('player-uuid-6', { uuid: 'player-uuid-6', name: 'Lagging2', gameMode: 0, ping: 20, displayName: null, properties: [] });
    await dispatch('s2c', 'player_info', { action: 'update_latency', data: [{ uuid: 'player-uuid-6', ping: 777 }] });
    expect(tracker.state.tabList.get('player-uuid-6')!.ping).toBe(777);
  });

  it('set_slot windowId=0: correct slot in inventory updated', async () => {
    await dispatch('s2c', 'set_slot', {
      windowId: 0, slot: 5,
      item: { blockId: 64, itemCount: 3, itemDamage: 0, nbtData: null },
    });
    const slot = tracker.state.inventory.slots[5];
    expect(slot).not.toBeNull();
    expect(slot!.blockId).toBe(64);
    expect(slot!.itemCount).toBe(3);
  });

  it('window_items windowId=0: all slots replaced', async () => {
    const items = new Array(45).fill(null);
    items[10] = { blockId: 1, itemCount: 1, itemDamage: 0, nbtData: null };
    await dispatch('s2c', 'window_items', { windowId: 0, items });
    expect(tracker.state.inventory.slots[10]!.blockId).toBe(1);
    expect(tracker.state.inventory.slots[0]).toBeNull();
  });

  it('held_item_slot: updates heldItemSlot', async () => {
    await dispatch('s2c', 'held_item_slot', { slot: 4 });
    expect(tracker.state.inventory.heldItemSlot).toBe(4);
  });

  it('map_chunk with no sections unloads the column, which is how 1.8 says so', async () => {
    await dispatch('s2c', 'map_chunk', { x: 10, z: 5, groundUp: true, bitMap: 0xFFFF, chunkData: emptyChunkData() });
    expect(tracker.state.chunks.has('10:5')).toBe(true);
    await dispatch('s2c', 'map_chunk', { x: 10, z: 5, groundUp: true, bitMap: 0, chunkData: Buffer.alloc(0) });
    expect(tracker.state.chunks.has('10:5')).toBe(false);
  });

  it('respawn: entities cleared, chunks cleared, player.dimension updated', async () => {
    tracker.state.entities.set(1, { entityId: 1, type: 'mob', typeId: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, velocityX: 0, velocityY: 0, velocityZ: 0, metadata: new Map(), equipment: [] });
    await dispatch('s2c', 'map_chunk', { x: 0, z: 0, groundUp: true, bitMap: 0xFFFF, chunkData: emptyChunkData() });
    await dispatch('s2c', 'respawn', { dimension: 1, difficulty: 0, gameMode: 0, levelType: 'default' });
    expect(tracker.state.entities.size).toBe(0);
    expect(tracker.state.chunks.size).toBe(0);
    expect(tracker.state.player.dimension).toBe(1);
  });

  it('scoreboard_objective action=0: objective created in state.objectives', async () => {
    await dispatch('s2c', 'scoreboard_objective', { name: 'obj1', action: 0, displayText: 'Score', type: 'integer' });
    expect(tracker.state.objectives.has('obj1')).toBe(true);
    expect(tracker.state.objectives.get('obj1')!.displayName).toBe('Score');
  });

  it('scoreboard_objective action=1: objective removed', async () => {
    tracker.state.objectives.set('obj2', { name: 'obj2', displayName: 'Old', type: 'integer' });
    await dispatch('s2c', 'scoreboard_objective', { name: 'obj2', action: 1 });
    expect(tracker.state.objectives.has('obj2')).toBe(false);
  });

  it('scoreboard_team mode=0 (create): team added with its colour', async () => {
    await dispatch('s2c', 'scoreboard_team', {
      team: 'team1', mode: 0, name: 'Team One',
      prefix: '[T]', suffix: '', friendlyFire: 0, nameTagVisibility: 'always', color: 14, players: [],
    });
    expect(tracker.state.teams.has('team1')).toBe(true);
    expect(tracker.state.teams.get('team1')!.color).toBe(14);
  });

  it('scoreboard_team mode=2 (update): applies the real colour BedWars sends after creation', async () => {
    tracker.state.teams.set('Red2', {
      name: 'Red2', displayName: '§fRed2', prefix: '', suffix: '',
      friendlyFire: 3, nameTagVisibility: 'always', color: 15, members: new Set(),
    });
    await dispatch('s2c', 'scoreboard_team', {
      team: 'Red2', mode: 2, name: '§fRed2',
      prefix: '§c§lR §r§c', suffix: '', friendlyFire: 3, nameTagVisibility: 'always', color: 15,
    });
    expect(tracker.state.teams.get('Red2')!.prefix).toBe('§c§lR §r§c');
  });

  it('scoreboard_team mode=3 (add players): players added to team members', async () => {
    tracker.state.teams.set('team2', { name: 'team2', displayName: 'T2', prefix: '', suffix: '', friendlyFire: 0, nameTagVisibility: 'always', color: 0, members: new Set() });
    await dispatch('s2c', 'scoreboard_team', { team: 'team2', mode: 3, players: ['Alice', 'Bob'] });
    const members = tracker.state.teams.get('team2')!.members;
    expect(members.has('Alice')).toBe(true);
    expect(members.has('Bob')).toBe(true);
  });

  it('entity_equipment: correct equipment slot updated on entity', async () => {
    tracker.state.entities.set(600, { entityId: 600, type: 'player', typeId: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, velocityX: 0, velocityY: 0, velocityZ: 0, metadata: new Map(), equipment: new Array(5).fill(null) });
    await dispatch('s2c', 'entity_equipment', {
      entityId: 600, slot: 0,
      item: { blockId: 276, itemCount: 1, itemDamage: 0, nbtData: null },
    });
    const eq = tracker.state.entities.get(600)!.equipment[0];
    expect(eq).not.toBeNull();
    expect(eq!.blockId).toBe(276);
  });

  describe('world updates', () => {
    async function loadChunk(chunkX: number, chunkZ: number) {
      await dispatch('s2c', 'map_chunk', {
        x: chunkX, z: chunkZ, groundUp: true, bitMap: 0xFFFF, chunkData: emptyChunkData(),
      });
    }

    it('map_chunk decodes the 1.8 section layout', async () => {
      await dispatch('s2c', 'map_chunk', {
        x: 0, z: 0, groundUp: true, bitMap: 0xFFFF,
        chunkData: chunkData((put) => {
          put(3, 70, 9, 35, 14);
          put(0, 8, 0, 7);
        }),
      });
      expect(tracker.getBlock(3, 70, 9)).toEqual({ id: 35, meta: 14 });
      expect(tracker.getBlock(0, 8, 0)).toEqual({ id: 7, meta: 0 });
      expect(tracker.getBlock(1, 70, 1)).toEqual({ id: 0, meta: 0 });
    });

    it('map_chunk keys the column by the packet x/z, so getBlock can find it', async () => {
      await dispatch('s2c', 'map_chunk', {
        x: -3, z: 7, groundUp: true, bitMap: 0xFFFF,
        chunkData: chunkData((put) => put(5, 70, 2, 41)),
      });
      expect(tracker.state.chunks.has('-3:7')).toBe(true);
      expect(tracker.getBlock(-3 * 16 + 5, 70, 7 * 16 + 2)).toEqual({ id: 41, meta: 0 });
    });

    it('map_chunk_bulk loads every column in the payload', async () => {
      const a = chunkData((put) => put(1, 70, 1, 57));
      const b = chunkData((put) => put(2, 70, 2, 42));
      await dispatch('s2c', 'map_chunk_bulk', {
        skyLightSent: true,
        meta: [{ x: 0, z: 0, bitMap: 0xFFFF }, { x: 1, z: 0, bitMap: 0xFFFF }],
        data: Buffer.concat([a, b]),
      });
      expect(tracker.getBlock(1, 70, 1)).toEqual({ id: 57, meta: 0 });
      expect(tracker.getBlock(16 + 2, 70, 2)).toEqual({ id: 42, meta: 0 });
    });

    it('a chunk payload that fails to decode leaves no half-written column behind', async () => {
      await dispatch('s2c', 'map_chunk', {
        x: 0, z: 0, groundUp: true, bitMap: 0xFFFF, chunkData: Buffer.alloc(64),
      });
      expect(tracker.state.chunks.has('0:0')).toBe(false);
      expect(tracker.getBlock(1, 70, 1)).toBeNull();
    });

    it('block_change writes the new state into the loaded world', async () => {
      await loadChunk(0, 0);
      // 35 << 4 | 3 — wool, meta 3.
      await dispatch('s2c', 'block_change', { location: { x: 3, y: 70, z: 5 }, type: (35 << 4) | 3 });
      expect(tracker.getBlock(3, 70, 5)).toEqual({ id: 35, meta: 3 });
    });

    it('block_change reports the previous state to listeners', async () => {
      await loadChunk(0, 0);
      const seen: unknown[] = [];
      tracker.onBlockUpdate((u) => seen.push(u));

      await dispatch('s2c', 'block_change', { location: { x: 1, y: 70, z: 1 }, type: 1 << 4 });
      await dispatch('s2c', 'block_change', { location: { x: 1, y: 70, z: 1 }, type: 0 });

      expect(seen).toEqual([
        { x: 1, y: 70, z: 1, oldId: 0, newId: 1 },
        { x: 1, y: 70, z: 1, oldId: 1, newId: 0 },
      ]);
    });

    it('an update in an unloaded chunk reports an unknown previous state', async () => {
      const seen: Array<{ oldId: number | null }> = [];
      tracker.onBlockUpdate((u) => seen.push(u));
      await dispatch('s2c', 'block_change', { location: { x: 500, y: 70, z: 500 }, type: 1 << 4 });
      expect(seen).toEqual([{ x: 500, y: 70, z: 500, oldId: null, newId: 1 }]);
    });

    it('treats a section the server never sent as air, not as unknown', async () => {
      await loadChunk(0, 0);
      // 1.8 omits all-air sections; within a loaded column they are still air.
      expect(tracker.getBlock(1, 85, 1)).toEqual({ id: 0, meta: 0 });
    });

    it('tracks building up into a section the server never sent', async () => {
      await loadChunk(0, 0);
      await dispatch('s2c', 'block_change', { location: { x: 1, y: 85, z: 1 }, type: 1 << 4 });
      expect(tracker.getBlock(1, 85, 1)).toEqual({ id: 1, meta: 0 });
    });

    it('multi_block_change unpacks the chunk-local coordinates of each record', async () => {
      await loadChunk(2, -1);
      await dispatch('s2c', 'multi_block_change', {
        chunkX: 2, chunkZ: -1,
        records: [
          // horizontalPos packs x in the high nibble and z in the low nibble.
          { horizontalPos: (3 << 4) | 9, y: 70, blockId: 1 << 4 },
          { horizontalPos: (0 << 4) | 0, y: 71, blockId: (35 << 4) | 5 },
        ],
      });
      expect(tracker.getBlock(2 * 16 + 3, 70, -1 * 16 + 9)).toEqual({ id: 1, meta: 0 });
      expect(tracker.getBlock(2 * 16, 71, -1 * 16)).toEqual({ id: 35, meta: 5 });
    });
  });
});

describe('packet names', () => {
  const play = require('minecraft-data')('1.8.9').protocol.play;
  const has = (direction: 'toClient' | 'toServer', name: string) => `packet_${name}` in play[direction].types;

  it('every packet it listens to exists in 1.8.9', () => {
    expect([...tracker.subscribedPackets.s2c].filter(n => !has('toClient', n))).toEqual([]);
    expect([...tracker.subscribedPackets.c2s].filter(n => !has('toServer', n))).toEqual([]);
  });

  it('every protected packet exists in 1.8.9', () => {
    expect([...UNSAFE_PACKETS].filter(n => !has('toClient', n) && !has('toServer', n))).toEqual([]);
  });

  it('spawn_entity: tracks the object with and without a velocity', async () => {
    const base = { type: 2, x: 32, y: 64, z: 96, yaw: 0, pitch: 0 };
    await dispatch('s2c', 'spawn_entity', { ...base, entityId: 7, objectData: 0 });
    await dispatch('s2c', 'spawn_entity', { ...base, entityId: 8, objectData: 1, velocity: { x: 5, y: 6, z: 7 } });
    expect(tracker.state.entities.get(7)).toMatchObject({ type: 'object', x: 1, y: 2, z: 3, velocityX: 0 });
    expect(tracker.state.entities.get(8)).toMatchObject({ velocityX: 5, velocityY: 6, velocityZ: 7 });
  });
});

describe('own movement', () => {
  it('follows the packets the client sends', async () => {
    await dispatch('s2c', 'position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0 });
    await dispatch('c2s', 'position', { x: 50, y: 65, z: -3, onGround: false });
    await dispatch('c2s', 'look', { yaw: 90, pitch: 10, onGround: true });
    expect(tracker.state.player).toMatchObject({ x: 50, y: 65, z: -3, yaw: 90, pitch: 10, onGround: true });
  });
});
