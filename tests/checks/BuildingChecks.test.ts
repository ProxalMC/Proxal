import { describe, it, expect } from 'vitest';
import { ScaffoldA, FastPlaceA } from '../../plugins/anticheat/checks/building';
import { createAcPlayer } from '../../plugins/anticheat/AcTracker';
import { defaultsOf } from '../helpers/plugin';
import { AcPlayer, AnticheatConfig, CheckContext } from '../../plugins/anticheat/types';

const V4 = '00000000-0000-4000-8000-000000000001';

function ctx(player: AcPlayer, checkName: string, extra: Partial<CheckContext> = {}): CheckContext {
  return {
    player,
    players: new Map([[player.uuid, player]]),
    config: JSON.parse(JSON.stringify(defaultsOf<AnticheatConfig>('anticheat').checks[checkName])),
    now: 1_000_000,
    getBlock: () => null,
    ...extra,
  };
}

describe('ScaffoldA', () => {
  const SOLID = { id: 1, meta: 0 };

  /** A world where only the listed coordinates hold a block; everything else is air. */
  function world(...solid: Array<[number, number, number]>) {
    const keys = new Set(solid.map(([x, y, z]) => `${x},${y},${z}`));
    return (x: number, y: number, z: number) => (keys.has(`${x},${y},${z}`) ? SOLID : { id: 0, meta: 0 });
  }

  /**
   * A player bridging backwards along -Z: standing on the block at (0,10,0) and
   * extending the walkway to (0,10,-1) by clicking the north face of (0,10,0).
   */
  function bridger(): AcPlayer {
    const p = createAcPlayer(V4, 'Bob', 7);
    p.gameMode = 0;
    p.pos = { x: 0.5, y: 11, z: 0.5 };
    p.lastPos = { ...p.pos };
    p.lastYaw = null;
    p.lastPitch = null;
    return p;
  }

  const placed = { x: 0, y: 10, z: -1 };
  const support = world([0, 10, 0]);

  it('does not flag a normal bridge placement the player is looking at', () => {
    const p = bridger();
    // Facing -Z and looking steeply down onto the face being clicked.
    p.yaw = 180;
    p.pitch = 77;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(-1);
  });

  it('flags a placement made while looking straight ahead', () => {
    const p = bridger();
    // Scaffold keeps the head level and places behind and below regardless.
    p.yaw = 180;
    p.pitch = 0;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(1);
  });

  it('flags a placement made while facing away from the block', () => {
    const p = bridger();
    // Facing +Z at a shallow angle, away from a block placed behind and below.
    // (A near-vertical look is deliberately not flagged whatever the yaw, since
    // looking straight down really can reach the face from any facing.)
    p.yaw = 0;
    p.pitch = 30;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(1);
  });

  it('flags a block placed against nothing at all', () => {
    const p = bridger();
    p.yaw = 180;
    p.pitch = 77;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: world() }))).toBe(1);
  });

  it('stays silent when a neighbouring chunk is not loaded', () => {
    const p = bridger();
    p.yaw = 180;
    p.pitch = 0;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: () => null }))).toBe(0);
  });

  it('accepts the rotation from the previous tick when the newest one has moved on', () => {
    const p = bridger();
    // Newest rotation is already snapped away; the placement matches the prior one.
    p.yaw = 0;
    p.pitch = -30;
    p.lastYaw = 180;
    p.lastPitch = 77;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(-1);
  });

  it('ignores placements out of reach, which are not this player to begin with', () => {
    const p = bridger();
    p.pos = { x: 0.5, y: 11, z: 40 };
    p.lastPos = { ...p.pos };
    p.yaw = 180;
    p.pitch = 0;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(0);
  });

  it('ignores creative and spectator players', () => {
    for (const gameMode of [1, 3]) {
      const p = bridger();
      p.gameMode = gameMode;
      p.yaw = 0;
      p.pitch = 0;
      expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(0);
    }
  });

  it('holds off right after a teleport, where tracked state is stale', () => {
    const p = bridger();
    p.yaw = 0;
    p.pitch = 0;
    p.lastTeleportTime = 1_000_000 - 500;
    expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: placed, getBlock: support }))).toBe(0);
  });

  describe('own placements, checked against the exact cursor position', () => {
    it('accepts a placement whose cursor matches where the player is looking', () => {
      const p = bridger();
      p.isSelf = true;
      p.yaw = 180;
      p.pitch = 77;
      // Clicked point on the north face of (0,10,0), which sits below and ahead.
      const hit = { x: 0.5, y: 10.5, z: 0.0 };
      expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: { ...placed, hit }, getBlock: support }))).toBe(-1);
    });

    it('flags a placement whose cursor is nowhere near the crosshair', () => {
      const p = bridger();
      p.isSelf = true;
      p.yaw = 180;
      p.pitch = 0;
      const hit = { x: 0.5, y: 10.5, z: 0.0 };
      expect(ScaffoldA.run(ctx(p, 'ScaffoldA', { placedBlock: { ...placed, hit }, getBlock: support }))).toBe(1);
    });
  });

  it('runs on observed players, not only the proxy user', () => {
    expect(ScaffoldA.selfOnly).toBeUndefined();
    expect(ScaffoldA.trigger).toBe('blockPlace');
    expect(defaultsOf<AnticheatConfig>('anticheat').checks.ScaffoldA.runCheckOnSelf).toBe(true);
  });
});

describe('FastPlaceA', () => {
  const LIMIT = 12;

  function player(): AcPlayer {
    const p = createAcPlayer(V4, 'Bob', 7);
    p.gameMode = 0;
    return p;
  }

  /** Feed `count` placements spread evenly over `spanMs`, returning the last verdict. */
  function place(p: AcPlayer, count: number, spanMs: number, startAt = 1_000_000): number {
    let verdict = 0;
    for (let i = 0; i < count; i++) {
      const now = startAt + Math.round((i * spanMs) / count);
      verdict = FastPlaceA.run(ctx(p, 'FastPlaceA', { now, placedBlock: { x: 0, y: 0, z: 0 } }));
    }
    return verdict;
  }

  it('ignores a bridging pace, which is bounded by how fast you can move', () => {
    expect(place(player(), 6, 1000)).toBe(0);
  });

  it('ignores a burst of hand-clicked placements', () => {
    expect(place(player(), LIMIT, 1000)).toBe(0);
  });

  it('flags a rate no hand reaches', () => {
    expect(place(player(), LIMIT + 6, 1000)).toBe(1);
  });

  it('flags a scaffold placing on every tick', () => {
    expect(place(player(), 20, 1000)).toBe(1);
  });

  it('forgets placements once they leave the window', () => {
    const p = player();
    // A fast burst, then a long pause: the burst must not count against the next one.
    place(p, LIMIT + 6, 500);
    expect(place(p, 4, 500, 1_010_000)).toBe(0);
  });

  it('does not treat a long slow session as a fast rate', () => {
    expect(place(player(), 60, 20_000)).toBe(0);
  });

  it('honours a configured ceiling', () => {
    const p = player();
    const run = (now: number) => FastPlaceA.run({
      ...ctx(p, 'FastPlaceA', { now, placedBlock: { x: 0, y: 0, z: 0 } }),
      config: { ...ctx(p, 'FastPlaceA').config, maxPlacesPerSecond: 3 },
    });
    let verdict = 0;
    for (let i = 0; i < 5; i++) verdict = run(1_000_000 + i * 50);
    expect(verdict).toBe(1);
  });

  it('runs on observed players and on the proxy user', () => {
    expect(FastPlaceA.selfOnly).toBeUndefined();
    expect(FastPlaceA.trigger).toBe('blockPlace');
    expect(defaultsOf<AnticheatConfig>('anticheat').checks.FastPlaceA.runCheckOnSelf).toBe(true);
  });
});
