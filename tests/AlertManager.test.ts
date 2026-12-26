import { describe, it, expect, beforeEach } from 'vitest';
import { AlertManager, IAlertSink } from '../plugins/anticheat/AlertManager';
import { createAcPlayer } from '../plugins/anticheat/AcTracker';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig } from '../plugins/anticheat/types';
import { TeamState } from '../src/types/state';

const V4 = '00000000-0000-4000-8000-000000000001';

interface Sent { name: string; data: Record<string, unknown> }

let toClient: Sent[];
let toServer: Sent[];
let sink: IAlertSink;
let cfg: AnticheatConfig;
let teams: Map<string, TeamState>;

function makeManager(): AlertManager {
  return new AlertManager(sink, () => cfg, '§7[Proxal]', () => teams);
}

beforeEach(() => {
  toClient = [];
  toServer = [];
  sink = {
    sendToClient: (name, data) => { toClient.push({ name, data }); },
    sendToServer: (name, data) => { toServer.push({ name, data }); },
  };
  cfg = defaultsOf<AnticheatConfig>('anticheat');
  teams = new Map();
});

describe('AlertManager.flag', () => {
  it('sends one chat packet naming the check and VL', () => {
    const p = createAcPlayer(V4, 'Alice', 5);
    makeManager().flag(p, 'ScaffoldA', 10, 1000);
    expect(toClient).toHaveLength(1);
    expect(toClient[0].name).toBe('chat');
    const parts = JSON.parse(toClient[0].data.message as string) as Array<Record<string, unknown>>;
    const text = parts.map(c => c.text as string).join('');
    expect(text).toContain('Alice');
    expect(text).toContain('ScaffoldA');
    expect(text).toContain('VL: 10');
  });

  it('attaches a /wdr click event and a hover hint', () => {
    const p = createAcPlayer(V4, 'Alice', 5);
    makeManager().flag(p, 'ScaffoldA', 10, 1000);
    const parts = JSON.parse(toClient[0].data.message as string) as Array<Record<string, unknown>>;
    const clickable = parts.find(c => c.clickEvent) as unknown as Record<string, Record<string, string>>;
    expect(clickable.clickEvent.action).toBe('run_command');
    expect(clickable.clickEvent.value).toBe('/wdr Alice');
    expect(clickable.hoverEvent.action).toBe('show_text');
    expect(clickable.hoverEvent.value).toContain('Alice');
  });

  it('wraps the name in the scoreboard team prefix and suffix', () => {
    const p = createAcPlayer(V4, 'Alice', 5);
    teams.set('red', {
      name: 'red', displayName: 'Red', prefix: '§c[R] ', suffix: ' §7(t)',
      friendlyFire: 0, nameTagVisibility: 'always', color: 0, members: new Set(['Alice']),
    });
    makeManager().flag(p, 'ScaffoldA', 10, 1000);
    const parts = JSON.parse(toClient[0].data.message as string) as Array<Record<string, unknown>>;
    const text = parts.map(c => c.text as string).join('');
    expect(text).toContain('§c[R] Alice §7(t)');
  });

  it('stops after maxAlerts inside the rate-limit window', () => {
    cfg.rateLimit.maxAlerts = 2;
    const p = createAcPlayer(V4, 'Alice', 5);
    const m = makeManager();
    expect(m.flag(p, 'ScaffoldA', 10, 1000)).toBe(true);
    expect(m.flag(p, 'ScaffoldA', 11, 1100)).toBe(true);
    expect(m.flag(p, 'ScaffoldA', 12, 1200)).toBe(false);
    expect(toClient).toHaveLength(2);
  });

  it('starts a fresh window once timeWindowMs has elapsed', () => {
    cfg.rateLimit.maxAlerts = 1;
    cfg.rateLimit.timeWindowMs = 1000;
    const p = createAcPlayer(V4, 'Alice', 5);
    const m = makeManager();
    expect(m.flag(p, 'ScaffoldA', 10, 1000)).toBe(true);
    expect(m.flag(p, 'ScaffoldA', 11, 1500)).toBe(false);
    expect(m.flag(p, 'ScaffoldA', 12, 2500)).toBe(true);
  });

  it('sends no /wdr while autoWdr is globally disabled', () => {
    cfg.checks.ScaffoldA.autoWdr = true;
    const p = createAcPlayer(V4, 'Alice', 5);
    makeManager().flag(p, 'ScaffoldA', 10, 1000);
    expect(toServer).toHaveLength(0);
  });

  it('sends /wdr at most maxPerPlayerPerSession times when enabled', () => {
    cfg.autoWdr.enabled = true;
    cfg.checks.ScaffoldA.autoWdr = true;
    const p = createAcPlayer(V4, 'Alice', 5);
    const m = makeManager();
    m.flag(p, 'ScaffoldA', 10, 1000);
    m.flag(p, 'ScaffoldA', 11, 1100);
    expect(toServer).toHaveLength(1);
    expect(toServer[0].name).toBe('chat');
    expect(toServer[0].data.message).toBe('/wdr Alice');
  });

  it('counts reports per player even after they leave and re-enter view', () => {
    cfg.autoWdr.enabled = true;
    cfg.checks.ScaffoldA.autoWdr = true;
    const m = makeManager();
    for (let i = 0; i < 3; i++) m.flag(createAcPlayer(V4, 'Alice', 5), 'ScaffoldA', 10, 1000);
    expect(toServer).toHaveLength(1);
    m.resetSession();
    m.flag(createAcPlayer(V4, 'Alice', 5), 'ScaffoldA', 10, 1000);
    expect(toServer).toHaveLength(2);
  });

  it('never reports the proxy user', () => {
    cfg.autoWdr.enabled = true;
    cfg.checks.ScaffoldA.autoWdr = true;
    makeManager().flag(createAcPlayer('self', 'Me', 1, true), 'ScaffoldA', 10, 1000);
    expect(toClient).toHaveLength(1);
    expect(toServer).toHaveLength(0);
  });

  it('leaves autoWdr alone for a check that did not opt in', () => {
    cfg.autoWdr.enabled = true;
    const p = createAcPlayer(V4, 'Alice', 5);
    makeManager().flag(p, 'ScaffoldA', 10, 1000);
    expect(toServer).toHaveLength(0);
  });
});
