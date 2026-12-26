import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { GameStateTracker } from '../src/core/GameStateTracker';
import { AnticheatEngine } from '../plugins/anticheat/AnticheatEngine';
import { AlertManager, IAlertSink } from '../plugins/anticheat/AlertManager';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig } from '../plugins/anticheat/types';
import { TeamState } from '../src/types/state';

const PrismarineChunk = require('prismarine-chunk')('1.8');
const { Vec3 } = require('vec3');

const V4 = '00000000-0000-4000-8000-000000000001';
const DEGREES_PER_STEP = 360 / 256;

/**
 * The whole path a real placement takes: terrain from map_chunk, the placement
 * from block_change, the placer's position and rotation from entity packets.
 * Every one of those decodes differently, and the check is only as good as the
 * weakest of them, so none of it is stubbed here.
 */
describe('scaffold detection over the real packet path', () => {
  let bus: PacketBus;
  let tracker: GameStateTracker;
  let engine: AnticheatEngine;
  let cfg: AnticheatConfig;
  let alerts: string[];
  let clock: number;

  async function dispatch(name: string, data: Record<string, unknown>): Promise<void> {
    await bus.dispatch(bus.createEvent('s2c', name, data));
  }

  beforeEach(async () => {
    alerts = [];
    clock = 1_000_000;
    cfg = defaultsOf<AnticheatConfig>('anticheat');
    cfg.gracePeriodMs = 0;
    cfg.checks.ScaffoldA.vl = 1;

    bus = new PacketBus(false);
    tracker = new GameStateTracker();
    tracker.subscribe(bus);

    const sink: IAlertSink = {
      sendToClient: (_name, data) => { alerts.push(String(data.message)); },
      sendToServer: () => {},
    };
    engine = new AnticheatEngine({
      getConfig: () => cfg,
      alerts: new AlertManager(sink, () => cfg, '§7[Proxal]', () => new Map<string, TeamState>()),
      log: { error: () => {} },
      getBlock: (x, y, z) => tracker.getBlock(x, y, z),
      now: () => clock,
    });
    tracker.onBlockUpdate((u) => engine.handleBlockUpdate(u));
    engine.subscribe(bus);

    // An island of stone at y=63 filling the chunk's first few columns.
    const chunk = new PrismarineChunk();
    for (let x = 0; x < 4; x++) {
      for (let z = 0; z < 4; z++) chunk.setBlockType(new Vec3(x, 63, z), 1);
    }
    await dispatch('map_chunk', { x: 0, z: 0, groundUp: true, bitMap: 0xFFFF, chunkData: chunk.dump() });
  });

  afterEach(() => engine.stop());

  /** Put the player on the island edge at (0.5, 64, 3.5), where the bridge starts. */
  async function stand(yawDeg: number, pitchDeg: number): Promise<void> {
    await dispatch('named_entity_spawn', {
      entityId: 5, playerUUID: V4, name: 'Enemy',
      x: 32 * 0.5, y: 32 * 64, z: 32 * 3.5,
      yaw: Math.round(yawDeg / DEGREES_PER_STEP),
      pitch: Math.round(pitchDeg / DEGREES_PER_STEP),
    });
    // Spawning counts as a teleport, which the check sits out for a second.
    clock += 2000;
  }

  /** The server confirming a block appeared, exactly as it does for a real placement. */
  async function blockAppears(x: number, y: number, z: number): Promise<void> {
    await dispatch('block_change', { location: { x, y, z }, type: 1 << 4 });
  }

  it('reads the world back after loading a chunk', () => {
    expect(tracker.getBlock(0, 63, 0)).toEqual({ id: 1, meta: 0 });
    expect(tracker.getBlock(0, 64, 0)).toEqual({ id: 0, meta: 0 });
  });

  it('decodes an observed player rotation into degrees', async () => {
    await stand(90, 77);
    const p = engine.tracker.byEntity(5)!;
    expect(p.yaw).toBeCloseTo(90, 0);
    expect(p.pitch).toBeCloseTo(77, 0);
  });

  it('flags a placement made while looking level, as a scaffold mod does', async () => {
    await stand(0, 0);
    await blockAppears(0, 63, 4);
    expect(alerts.some(m => m.includes('ScaffoldA'))).toBe(true);
  });

  it('leaves a placement the player is looking down at alone', async () => {
    await stand(0, 77);
    await blockAppears(0, 63, 4);
    expect(alerts.some(m => m.includes('ScaffoldA'))).toBe(false);
  });

  it('flags a block that appears with nothing to have been placed against', async () => {
    await stand(0, 77);
    // Out past the island edge, touching nothing. Kept clear of x=0 so every
    // neighbour is inside the one loaded chunk and genuinely known to be air.
    await blockAppears(1, 63, 6);
    expect(alerts.some(m => m.includes('ScaffoldA'))).toBe(true);
  });

  it('tracks a bridge block by block, so each new one has the last as support', async () => {
    await stand(0, 77);
    await blockAppears(0, 63, 4);
    await blockAppears(0, 63, 5);
    // Both were placed against real support and looked at, so neither flags.
    expect(alerts.some(m => m.includes('ScaffoldA'))).toBe(false);
    expect(tracker.getBlock(0, 63, 5)).toEqual({ id: 1, meta: 0 });
  });
});
