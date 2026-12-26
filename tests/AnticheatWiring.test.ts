import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { AnticheatEngine } from '../plugins/anticheat/AnticheatEngine';
import { AlertManager, IAlertSink } from '../plugins/anticheat/AlertManager';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig } from '../plugins/anticheat/types';
import { GameStateTracker } from '../src/core/GameStateTracker';
import { EntityState, TabListEntry, TeamState } from '../src/types/state';

const V4 = '00000000-0000-4000-8000-000000000001';

let bus: PacketBus;
let engine: AnticheatEngine;
let cfg: AnticheatConfig;
let sent: Array<{ name: string; data: Record<string, unknown> }>;
let clock: number;
/** Swapped per test to stand in for the loaded world. */
let world: (x: number, y: number, z: number) => { id: number; meta: number } | null;

async function dispatch(direction: 's2c' | 'c2s', name: string, data: Record<string, unknown>): Promise<void> {
  await bus.dispatch(bus.createEvent(direction, name, data));
}

beforeEach(() => {
  sent = [];
  clock = 1_000_000;
  cfg = defaultsOf<AnticheatConfig>('anticheat');
  cfg.gracePeriodMs = 0;
  world = () => null;
  bus = new PacketBus(false);
  const sink: IAlertSink = {
    sendToClient: (name, data) => { sent.push({ name, data }); },
    sendToServer: () => {},
  };
  const alerts = new AlertManager(sink, () => cfg, '§7[Proxal]', () => new Map<string, TeamState>());
  engine = new AnticheatEngine({
    getConfig: () => cfg,
    alerts,
    log: { error: () => {} },
    getBlock: (x, y, z) => world(x, y, z),
    now: () => clock,
  });
  engine.subscribe(bus);
});

afterEach(() => {
  engine.stop();
});

describe('packet wiring', () => {
  it('named_entity_spawn converts fixed-point coordinates', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, name: 'Alice',
      x: 32 * 10, y: 32 * 64, z: 32 * -20, yaw: 0, pitch: 0,
    });
    const p = engine.tracker.byEntity(5)!;
    expect(p.pos).toEqual({ x: 10, y: 64, z: -20 });
  });

  it('rel_entity_move applies /32 deltas', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, name: 'Alice', x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    clock += 50;
    await dispatch('s2c', 'rel_entity_move', { entityId: 5, dX: 32, dY: 0, dZ: 0, onGround: true });
    expect(engine.tracker.byEntity(5)!.pos.x).toBeCloseTo(1);
  });

  it('an NPC with a v2 UUID is never tracked', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 7, playerUUID: '00000000-0000-2000-8000-000000000002', name: 'Npc',
      x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
    });
    expect(engine.tracker.byEntity(7)).toBeUndefined();
  });

  it('entity_destroy removes the player from both indexes', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, name: 'Alice', x: 0, y: 0, z: 0, yaw: 0, pitch: 0,
    });
    await dispatch('s2c', 'entity_destroy', { entityIds: [5] });
    expect(engine.tracker.players.size).toBe(0);
  });

  it('a flagged check produces a chat alert', async () => {
    cfg.checks.ScaffoldA.vl = 1;
    world = (x, y, z) => (x === 0 && y === 62 && z === 0 ? { id: 1, meta: 0 } : { id: 0, meta: 0 });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, name: 'Alice', x: 32 * 0.5, y: 32 * 64, z: 32 * 3, yaw: 0, pitch: 0,
    });
    clock += 2000;
    engine.handleBlockUpdate({ x: 0, y: 63, z: 0, oldId: 0, newId: 1 });
    expect(sent.some(s => s.name === 'chat' && String(s.data.message).includes('ScaffoldA'))).toBe(true);
  });

  it('anticheat handlers never cancel or mutate a packet', async () => {
    const event = bus.createEvent('s2c', 'entity_teleport', {
      entityId: 5, x: 1, y: 2, z: 3, yaw: 0, pitch: 0, onGround: true,
    });
    const before = JSON.stringify(event.data);
    await bus.dispatch(event);
    expect(event.cancelled).toBe(false);
    expect(JSON.stringify(event.data)).toBe(before);
  });

  /** Stand on top of the block at (0,63,0) and click its top face. */
  async function ownPlacement(pitch: number): Promise<void> {
    cfg.checks.ScaffoldA.vl = 1;
    await dispatch('s2c', 'login', { entityId: 1, gameMode: 0, dimension: 0 });
    await dispatch('c2s', 'position_look', { x: 0.5, y: 64, z: 3.0, yaw: 180, pitch, onGround: true });
    await dispatch('c2s', 'block_place', {
      location: { x: 0, y: 63, z: 0 },
      direction: 1,
      cursorX: 8, cursorY: 16, cursorZ: 8,
    });
  }

  it('a client block_place whose cursor contradicts the look direction flags ScaffoldA', async () => {
    // Looking level while claiming to have clicked a block below and ahead.
    await ownPlacement(0);
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(true);
  });

  it('a client block_place the player is actually looking at does not flag', async () => {
    await ownPlacement(30);
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(false);
  });
});

describe('player name resolution', () => {
  it('names the flagged player from the tab list, since spawn packets carry no name', async () => {
    cfg.checks.ScaffoldA.vl = 1;
    world = (x, y, z) => (x === 0 && y === 62 && z === 0 ? { id: 1, meta: 0 } : { id: 0, meta: 0 });
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 32 * 0.5, y: 32 * 64, z: 32 * 3, yaw: 0, pitch: 0,
    });
    clock += 2000;
    engine.handleBlockUpdate({ x: 0, y: 63, z: 0, oldId: 0, newId: 1 });
    const alert = sent.find(s => String(s.data.message).includes('ScaffoldA'));
    expect(alert).toBeDefined();
    expect(String(alert!.data.message)).toContain('Alice');
  });

  it('keeps the tab-list name when player_info arrives after the spawn', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    expect(engine.tracker.byEntity(5)!.username).toBe('Alice');
  });

  it('falls back to a placeholder when no name is known yet', async () => {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    expect(engine.tracker.byEntity(5)!.username).toBe('Unknown');
  });
});

describe('real 1.8 packet shapes', () => {
  it('entity_move_look updates position and rotation', async () => {
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    clock += 50;
    await dispatch('s2c', 'entity_move_look', {
      entityId: 5, dX: 32, dY: 0, dZ: 0, yaw: 64, pitch: 16, onGround: true,
    });
    const p = engine.tracker.byEntity(5)!;
    expect(p.pos.x).toBeCloseTo(1);
    // Observed rotations arrive as a signed byte spanning the circle, not degrees.
    expect(p.yaw).toBeCloseTo(90);
    expect(p.pitch).toBeCloseTo(22.5);
  });

  it('player_info remove_player drops the tracked player and its cached name', async () => {
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    await dispatch('s2c', 'player_info', { action: 'remove_player', data: [{ uuid: V4 }] });
    expect(engine.tracker.players.size).toBe(0);
    expect(engine.tracker.nameByUuid.has(V4)).toBe(false);
  });

  it('player_info update_latency does not touch the name', async () => {
    await dispatch('s2c', 'player_info', {
      action: 'add_player',
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    await dispatch('s2c', 'player_info', { action: 'update_latency', data: [{ uuid: V4, ping: 120 }] });
    const p = engine.tracker.byEntity(5)!;
    expect(p.username).toBe('Alice');
  });

  it('still understands numeric actions from servers that send them raw', async () => {
    await dispatch('s2c', 'player_info', {
      action: 0,
      data: [{ uuid: V4, name: 'Alice', properties: [], gamemode: 0, ping: 30 }],
    });
    await dispatch('s2c', 'named_entity_spawn', {
      entityId: 5, playerUUID: V4, x: 0, y: 32 * 64, z: 0, yaw: 0, pitch: 0,
    });
    expect(engine.tracker.byEntity(5)!.username).toBe('Alice');
  });
});

describe('attributing a world block change to the player who placed it', () => {
  const V4_B = '00000000-0000-4000-8000-000000000002';

  /** Put a tracked player on top of the block at (0,63,0), facing -Z. */
  async function spawn(uuid: string, entityId: number, x: number, z: number): Promise<void> {
    await dispatch('s2c', 'named_entity_spawn', {
      entityId, playerUUID: uuid, name: `P${entityId}`,
      x: 32 * x, y: 32 * 64, z: 32 * z, yaw: 0, pitch: 0,
    });
  }

  function place(x: number, y: number, z: number) {
    // Spawning counts as a teleport, and the check sits out the second after one.
    clock += 2000;
    engine.handleBlockUpdate({ x, y, z, oldId: 0, newId: 1 });
  }

  beforeEach(() => {
    cfg.checks.ScaffoldA.vl = 1;
    // Solid ground under the placement, so it has a face to have been clicked.
    world = (x, y, z) => (x === 0 && y === 62 && z === 0 ? { id: 1, meta: 0 } : { id: 0, meta: 0 });
  });

  it('flags the single nearby player when the placement contradicts their view', async () => {
    await spawn(V4, 5, 0.5, 3.0);
    place(0, 63, 0);
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(true);
  });

  it('stays silent when two players could equally have placed the block', async () => {
    await spawn(V4, 5, 0.5, 3.0);
    await spawn(V4_B, 6, 0.5, 2.0);
    place(0, 63, 0);
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(false);
  });

  it('ignores a block that merely changed rather than appeared', async () => {
    await spawn(V4, 5, 0.5, 3.0);
    clock += 2000;
    engine.handleBlockUpdate({ x: 0, y: 63, z: 0, oldId: 1, newId: 35 });
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(false);
  });

  it('ignores blocks that appear on their own, like flowing water', async () => {
    await spawn(V4, 5, 0.5, 3.0);
    clock += 2000;
    engine.handleBlockUpdate({ x: 0, y: 63, z: 0, oldId: 0, newId: 9 });
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(false);
  });

  it('ignores a placement with nobody in range to have made it', async () => {
    await spawn(V4, 5, 40, 40);
    place(0, 63, 0);
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(false);
  });

  it('leaves spectators out of attribution entirely', async () => {
    await spawn(V4, 5, 0.5, 3.0);
    await spawn(V4_B, 6, 0.5, 2.0);
    engine.tracker.byEntity(6)!.gameMode = 3;
    place(0, 63, 0);
    // The spectator no longer competes, so the remaining player is unambiguous.
    expect(sent.some(s => String(s.data.message).includes('ScaffoldA'))).toBe(true);
  });
});

describe('keeping track of who is here', () => {
  const spawnOpponent = () => dispatch('s2c', 'named_entity_spawn', {
    entityId: 9, playerUUID: V4, x: 64, y: 64 * 32, z: 0, yaw: 0, pitch: -64, currentItem: 0, metadata: [],
  });
  const placeBeside = () => {
    for (let i = 0; i < 14; i++) {
      clock += 1500;
      engine.handleBlockUpdate({ x: 1, y: 64, z: 1, oldId: 0, newId: 35 });
    }
  };

  it('does not blame an opponent for blocks the user places after a respawn', async () => {
    world = (_x, y) => (y === 63 ? { id: 1, meta: 0 } : { id: 0, meta: 0 });
    await dispatch('s2c', 'login', { entityId: 1, gameMode: 0 });
    await dispatch('s2c', 'respawn', { dimension: 0 });
    await dispatch('s2c', 'position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0 });
    await spawnOpponent();
    clock += 5000;
    placeBeside();
    expect(sent).toEqual([]);
    expect(engine.tracker.byEntity(1)?.isSelf).toBe(true);
  });

  it('forgets everyone from the last server on a new login', async () => {
    await dispatch('s2c', 'login', { entityId: 1, gameMode: 0 });
    await dispatch('s2c', 'player_info', { action: 'add_player', data: [{ uuid: V4, name: 'Old' }] });
    await spawnOpponent();
    await dispatch('s2c', 'login', { entityId: 2, gameMode: 0 });
    expect([...engine.tracker.players.keys()]).toEqual(['self']);
    expect(engine.tracker.nameByUuid.size).toBe(0);
    expect(engine.tracker.byEntity(1)).toBeUndefined();
  });
});

describe('a game that was already going on', () => {
  it('is picked up with its players and their names', () => {
    const { state } = new GameStateTracker();
    Object.assign(state.player, { entityId: 1, gameMode: 0, x: 1, y: 64, z: 1 });
    state.tabList.set(V4, { uuid: V4, name: 'Alice' } as TabListEntry);
    const at = (entityId: number, type: string, uuid?: string) => ({ entityId, type, uuid, x: 5, y: 64, z: 5, yaw: 64, pitch: 0 }) as EntityState;
    for (const entity of [at(5, 'player', V4), at(6, 'mob'), at(7, 'player', V4.replace('-4', '-2'))]) state.entities.set(entity.entityId, entity);

    engine.setSelfName('Me');
    engine.adopt(state);
    expect([...engine.tracker.players.values()].map(p => p.username)).toEqual(['Me', 'Alice']);
    expect(engine.tracker.byEntity(5)).toMatchObject({ pos: { x: 5, y: 64, z: 5 }, yaw: 90 });
  });
});
