import { describe, it, expect, beforeEach } from 'vitest';
import { AcTracker, createAcPlayer, SELF_UUID } from '../plugins/anticheat/AcTracker';

const V4 = '00000000-0000-4000-8000-000000000001';
const V2 = '00000000-0000-2000-8000-000000000002';

let tracker: AcTracker;

beforeEach(() => {
  tracker = new AcTracker();
});

describe('AcTracker registry', () => {
  it('accepts version-4 UUIDs', () => {
    expect(AcTracker.isValidPlayerUuid(V4)).toBe(true);
  });

  it('rejects non-v4 UUIDs (NPCs) and garbage', () => {
    expect(AcTracker.isValidPlayerUuid(V2)).toBe(false);
    expect(AcTracker.isValidPlayerUuid('nope')).toBe(false);
    expect(AcTracker.isValidPlayerUuid(undefined)).toBe(false);
  });

  it('getOrCreate returns null for an invalid UUID and stores nothing', () => {
    expect(tracker.getOrCreate(V2, 'Npc', 5)).toBeNull();
    expect(tracker.players.size).toBe(0);
  });

  it('getOrCreate is idempotent and indexes by entityId', () => {
    const a = tracker.getOrCreate(V4, 'Alice', 5)!;
    const b = tracker.getOrCreate(V4, 'Alice', 5)!;
    expect(a).toBe(b);
    expect(tracker.byEntity(5)).toBe(a);
  });

  it('a changed entityId re-indexes and drops the stale entry', () => {
    const p = tracker.getOrCreate(V4, 'Alice', 5)!;
    tracker.getOrCreate(V4, 'Alice', 9);
    expect(tracker.byEntity(5)).toBeUndefined();
    expect(tracker.byEntity(9)).toBe(p);
  });

  it('the self player bypasses UUID validation', () => {
    const self = tracker.getOrCreate(SELF_UUID, 'Me', 1, true)!;
    expect(self.isSelf).toBe(true);
    expect(tracker.players.get(SELF_UUID)).toBe(self);
  });

  it('removeByEntityId clears both indexes', () => {
    tracker.getOrCreate(V4, 'Alice', 5);
    tracker.removeByEntityId(5);
    expect(tracker.players.size).toBe(0);
    expect(tracker.byEntity(5)).toBeUndefined();
  });
});

describe('AcTracker.updatePosition', () => {
  it('keeps the position before the last move', () => {
    const p = createAcPlayer(V4, 'Alice', 5);
    tracker.updatePosition(p, 1, 64, 0, 0, 0);
    tracker.updatePosition(p, 2, 64, 0, 0, 0);
    expect([p.lastPos.x, p.pos.x]).toEqual([1, 2]);
  });

  it('keeps the previous yaw/pitch and ignores null rotation', () => {
    const p = createAcPlayer(V4, 'Alice', 5);
    tracker.updatePosition(p, 0, 64, 0, 90, 10);
    tracker.updatePosition(p, 0, 64, 0, 180, 20);
    expect(p.lastYaw).toBe(90);
    expect(p.yaw).toBe(180);
    tracker.updatePosition(p, 0, 64, 0, null, null);
    expect(p.yaw).toBe(180);
    expect(p.lastYaw).toBe(90);
  });
});
