import { describe, it, expect, beforeEach } from 'vitest';
import { AnticheatEngine } from '../plugins/anticheat/AnticheatEngine';
import { AlertManager, IAlertSink } from '../plugins/anticheat/AlertManager';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig, CheckDef } from '../plugins/anticheat/types';
import { TeamState } from '../src/types/state';

const V4 = '00000000-0000-4000-8000-000000000001';

let sent: Array<{ name: string; data: Record<string, unknown> }>;
let cfg: AnticheatConfig;
let errors: string[];
let now: number;

function makeEngine(
  checks: CheckDef[],
  onViolation?: (player: string, check: string, vl: number) => void,
): AnticheatEngine {
  const sink: IAlertSink = {
    sendToClient: (name, data) => { sent.push({ name, data }); },
    sendToServer: () => {},
  };
  const teams = new Map<string, TeamState>();
  const alerts = new AlertManager(sink, () => cfg, '§7[Proxal]', () => teams);
  return new AnticheatEngine({
    getConfig: () => cfg,
    alerts,
    log: { error: (m: string) => errors.push(m) },
    getBlock: () => null,
    checks,
    now: () => now,
    onViolation,
  });
}

/** A check that always returns +1 violation. */
const alwaysFlag: CheckDef = { name: 'FastPlaceA', trigger: 'move', run: () => 1 };

beforeEach(() => {
  sent = [];
  errors = [];
  now = 1_000_000;
  cfg = defaultsOf<AnticheatConfig>('anticheat');
});

describe('violation bookkeeping', () => {
  it('accumulates VL and alerts exactly at the configured threshold', () => {
    cfg.checks.FastPlaceA.vl = 3;
    cfg.checks.FastPlaceA.cooldownMs = 0;
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    for (let i = 0; i < 3; i++) engine.runChecks(p, 'move');
    expect(p.violations.FastPlaceA).toBe(3);
    expect(sent).toHaveLength(1);
  });

  it('after the threshold, alerts only every alertBuffer violations', () => {
    cfg.checks.FastPlaceA.vl = 2;
    cfg.checks.FastPlaceA.cooldownMs = 0;
    cfg.checks.FastPlaceA.alertBuffer = 3;
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    for (let i = 0; i < 7; i++) engine.runChecks(p, 'move');
    // VL 2 (threshold), then 3 and 6 (multiples of the buffer)
    expect(sent).toHaveLength(3);
  });

  it('suppresses a second alert inside the cooldown', () => {
    cfg.checks.FastPlaceA.vl = 1;
    cfg.checks.FastPlaceA.alertBuffer = 1;
    cfg.checks.FastPlaceA.cooldownMs = 5000;
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    engine.runChecks(p, 'move');
    engine.runChecks(p, 'move');
    expect(sent).toHaveLength(1);
    now += 6000;
    engine.runChecks(p, 'move');
    expect(sent).toHaveLength(2);
  });

  it('a negative return decays VL but never below zero', () => {
    const decay: CheckDef = { name: 'FastPlaceA', trigger: 'move', run: () => -2 };
    const engine = makeEngine([decay]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    p.violations.FastPlaceA = 3;
    engine.runChecks(p, 'move');
    engine.runChecks(p, 'move');
    expect(p.violations.FastPlaceA).toBe(0);
  });
});

describe('the violation hook', () => {
  it('reports an alert that actually went out', () => {
    cfg.checks.FastPlaceA.vl = 2;
    cfg.checks.FastPlaceA.cooldownMs = 0;
    const seen: Array<[string, string, number]> = [];
    const engine = makeEngine([alwaysFlag], (player, check, vl) => seen.push([player, check, vl]));
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;

    engine.runChecks(p, 'move');
    expect(seen).toEqual([]);
    engine.runChecks(p, 'move');
    expect(seen).toEqual([['Alice', 'FastPlaceA', 2]]);
  });

  it('stays quiet for an alert the rate limit swallowed', () => {
    cfg.checks.FastPlaceA.vl = 1;
    cfg.checks.FastPlaceA.alertBuffer = 1;
    cfg.checks.FastPlaceA.cooldownMs = 0;
    // The AlertManager's own rate limit: flag() reports false once the window
    // is full, and nothing should be put on the stream for a line nobody saw.
    cfg.rateLimit = { enabled: true, maxAlerts: 1, timeWindowMs: 60_000 };
    const seen: string[] = [];
    const engine = makeEngine([alwaysFlag], (player) => seen.push(player));
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;

    engine.runChecks(p, 'move');
    engine.runChecks(p, 'move');
    expect(sent).toHaveLength(1);
    expect(seen).toHaveLength(1);
  });
});

describe('gating', () => {
  it('skips a check whose own enabled flag is false', () => {
    cfg.checks.FastPlaceA.enabled = false;
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    engine.runChecks(p, 'move');
    expect(p.violations.FastPlaceA ?? 0).toBe(0);
  });

  it('suppresses everything during the grace period', () => {
    cfg.checks.FastPlaceA.vl = 1;
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    engine.startGracePeriod();
    engine.runChecks(p, 'move');
    expect(sent).toHaveLength(0);
    now += cfg.gracePeriodMs + 1;
    engine.runChecks(p, 'move');
    expect(sent).toHaveLength(1);
  });

  it('only runs checks matching the current trigger', () => {
    const animOnly: CheckDef = { name: 'FastPlaceA', trigger: 'animation', run: () => 1 };
    const engine = makeEngine([animOnly]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    engine.runChecks(p, 'move');
    expect(p.violations.FastPlaceA ?? 0).toBe(0);
    engine.runChecks(p, 'animation');
    expect(p.violations.FastPlaceA).toBe(1);
  });

  it('skips selfOnly checks for remote players and non-self checks for the proxy user', () => {
    cfg.checks.FastPlaceA.runCheckOnSelf = false;
    const selfCheck: CheckDef = { name: 'ScaffoldA', trigger: 'move', selfOnly: true, run: () => 1 };
    const engine = makeEngine([selfCheck, alwaysFlag]);
    const remote = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    const self = engine.tracker.getOrCreate('self', 'Me', 1, true)!;
    engine.runChecks(remote, 'move');
    engine.runChecks(self, 'move');
    expect(remote.violations.ScaffoldA ?? 0).toBe(0);
    expect(remote.violations.FastPlaceA).toBe(1);
    expect(self.violations.ScaffoldA).toBe(1);
    expect(self.violations.FastPlaceA ?? 0).toBe(0);
  });

  it('runs a non-self check on the proxy user when runCheckOnSelf is set', () => {
    cfg.checks.ScaffoldA.runCheckOnSelf = true;
    const onSelf: CheckDef = { name: 'ScaffoldA', trigger: 'move', run: () => 1 };
    const engine = makeEngine([onSelf]);
    const self = engine.tracker.getOrCreate('self', 'Me', 1, true)!;
    engine.runChecks(self, 'move');
    expect(self.violations.ScaffoldA).toBe(1);
  });
});

describe('robustness', () => {
  it('a throwing check is logged once and then skipped for the session', () => {
    const boom: CheckDef = { name: 'FastPlaceA', trigger: 'move', run: () => { throw new Error('boom'); } };
    const engine = makeEngine([boom, { name: 'ScaffoldA', trigger: 'move', run: () => 1 }]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    engine.runChecks(p, 'move');
    engine.runChecks(p, 'move');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('FastPlaceA');
    // the healthy check keeps running
    expect(p.violations.ScaffoldA).toBe(2);
  });

  it('flushViolations resets VLs, alert timestamps and alert windows', () => {
    const engine = makeEngine([alwaysFlag]);
    const p = engine.tracker.getOrCreate(V4, 'Alice', 5)!;
    p.violations.FastPlaceA = 9;
    p.lastAlerts.FastPlaceA = 5;
    p.alertCountInWindow = 4;
    engine.flushViolations();
    expect(p.violations.FastPlaceA ?? 0).toBe(0);
    expect(p.lastAlerts.FastPlaceA ?? 0).toBe(0);
    expect(p.alertCountInWindow).toBe(0);
  });

  it('lookup finds a player case-insensitively by name', () => {
    const engine = makeEngine([]);
    engine.tracker.getOrCreate(V4, 'Alice', 5);
    expect(engine.lookup('alice')?.username).toBe('Alice');
    expect(engine.lookup('bob')).toBeUndefined();
  });

  it('stop() forgets all tracked players', () => {
    const engine = makeEngine([]);
    engine.tracker.getOrCreate(V4, 'Alice', 5);
    engine.stop();
    expect(engine.tracker.players.size).toBe(0);
  });
});
