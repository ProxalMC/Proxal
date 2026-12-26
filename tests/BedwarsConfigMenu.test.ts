import { describe, it, expect, beforeEach } from 'vitest';
import { applyStep, renderSection, SECTIONS } from '../plugins/bedwars/ConfigMenu';
import { ChatComponent } from '../src/core/MenuUi';
import { defaultsOf } from './helpers/plugin';
import { BedwarsConfig } from '../plugins/bedwars/types';

/** Every section of the menu, in order — what the old one-screen menu showed. */
function renderMenu(c: BedwarsConfig): ChatComponent[] {
  return SECTIONS.flatMap(section => renderSection(c, section));
}

let cfg: BedwarsConfig;

function plain(components: ChatComponent[]): string {
  return components.map(c => c.text).join('');
}

function commands(components: ChatComponent[]): string[] {
  return components
    .map(c => c.clickEvent?.value)
    .filter((v): v is string => typeof v === 'string');
}

beforeEach(() => {
  cfg = defaultsOf<BedwarsConfig>('bedwars');
});

describe('renderMenu', () => {
  it('shows every toggle and stepper', () => {
    const text = plain(renderMenu(cfg));
    for (const label of ['BedWars', 'API key', 'Cache', 'Auto /who', 'Lobby stats', 'Mentions', 'Ranking', 'Max teams', 'FKDR']) {
      expect(text).toContain(label);
    }
  });

  it('reports whether the API key is set without printing it', () => {
    expect(plain(renderMenu(cfg))).toContain('[not set]');
    cfg.hypixelApiKey = 'super-secret-key';
    const text = plain(renderMenu(cfg));
    expect(text).toContain('[set]');
    expect(text).not.toContain('super-secret-key');
  });

  it('suggests rather than runs the setkey command, so the key is not echoed', () => {
    const keyRow = renderMenu(cfg).find(c => c.clickEvent?.value.startsWith('/proxal bw setkey'));
    expect(keyRow?.clickEvent?.action).toBe('suggest_command');
  });

  it('renders a clickable chip for every stat field', () => {
    const menu = renderMenu(cfg);
    for (const label of ['Stars', 'FKDR', 'Finals', 'WLR', 'Wins', 'BBLR', 'Beds', 'KDR', 'Streak']) {
      expect(plain(menu)).toContain(`[${label}]`);
    }
    expect(commands(menu).filter(c => c.startsWith('/proxal bw set display.'))).toHaveLength(9);
  });

  it('colours a chip by whether the field is shown', () => {
    const on = renderMenu(cfg).find(c => c.clickEvent?.value === '/proxal bw set display.fkdr toggle');
    const off = renderMenu(cfg).find(c => c.clickEvent?.value === '/proxal bw set display.kdr toggle');
    expect(on?.text.startsWith('§a')).toBe(true);
    expect(off?.text.startsWith('§8')).toBe(true);
  });

  it('wires every button to a /proxal bw set command', () => {
    const clicks = commands(renderMenu(cfg)).filter(c => c.startsWith('/proxal bw set '));
    expect(clicks.length).toBeGreaterThan(8);
    for (const click of clicks) {
      expect(click).toMatch(/^\/proxal bw set [\w.]+ (up|down|toggle)$/);
    }
  });
});

describe('applyStep', () => {
  it('toggles a nested boolean', () => {
    expect(applyStep(cfg, 'teamRanking.enabled', 'toggle')).toBe(true);
    expect(cfg.teamRanking.enabled).toBe(false);
  });

  it('steps a numeric field along its ladder', () => {
    cfg.cacheTtlMs = 300_000;
    applyStep(cfg, 'cacheTtlMs', 'up');
    expect(cfg.cacheTtlMs).toBe(600_000);
    applyStep(cfg, 'cacheTtlMs', 'down');
    expect(cfg.cacheTtlMs).toBe(300_000);
  });

  it('clamps at both ends of a ladder', () => {
    cfg.teamRanking.maxTeams = 1;
    applyStep(cfg, 'teamRanking.maxTeams', 'down');
    expect(cfg.teamRanking.maxTeams).toBe(1);
    for (let i = 0; i < 20; i++) applyStep(cfg, 'teamRanking.maxTeams', 'up');
    expect(cfg.teamRanking.maxTeams).toBe(16);
  });

  it('snaps a hand-edited value onto the nearest rung', () => {
    cfg.cacheTtlMs = 250_000;
    applyStep(cfg, 'cacheTtlMs', 'up');
    expect(cfg.cacheTtlMs).toBe(300_000);
  });

  it('keeps weights free of floating point noise', () => {
    cfg.teamRanking.weights.fkdr = 0.5;
    applyStep(cfg, 'teamRanking.weights.fkdr', 'up');
    expect(cfg.teamRanking.weights.fkdr).toBe(0.6);
  });

  it('rejects unknown fields and mismatched directions', () => {
    expect(applyStep(cfg, 'nonsense', 'up')).toBe(false);
    expect(applyStep(cfg, 'enabled', 'up')).toBe(false);
    expect(applyStep(cfg, 'cacheTtlMs', 'toggle')).toBe(false);
  });

  it('toggles a stat display field', () => {
    expect(applyStep(cfg, 'display.kdr', 'toggle')).toBe(true);
    expect(cfg.display.kdr).toBe(true);
    applyStep(cfg, 'display.stars', 'toggle');
    expect(cfg.display.stars).toBe(false);
  });

  it('rejects an unknown display field', () => {
    expect(applyStep(cfg, 'display.nonsense', 'toggle')).toBe(false);
  });

  it('refuses to touch the API key through the stepper', () => {
    expect(applyStep(cfg, 'hypixelApiKey', 'toggle')).toBe(false);
    expect(cfg.hypixelApiKey).toBe('');
  });
});
