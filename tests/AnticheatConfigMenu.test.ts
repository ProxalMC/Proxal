import { describe, it, expect, beforeEach } from 'vitest';
import {
  renderOverview, renderCheck, renderGlobal, applyStep, pageCount, CHECKS_PER_PAGE,
} from '../plugins/anticheat/ConfigMenu';
import { ChatComponent } from '../src/core/MenuUi';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig } from '../plugins/anticheat/types';

let cfg: AnticheatConfig;

function plain(components: ChatComponent[]): string {
  return components.map(c => c.text).join('');
}

function commands(components: ChatComponent[]): string[] {
  return components
    .map(c => c.clickEvent?.value)
    .filter((v): v is string => typeof v === 'string');
}

beforeEach(() => {
  cfg = defaultsOf<AnticheatConfig>('anticheat');
});

/**
 * Paging is a property of the menu, not of how many checks happen to ship, so
 * the paging tests build their own list rather than riding on the real one.
 */
function withChecks(count: number): AnticheatConfig {
  const padded = JSON.parse(JSON.stringify(cfg)) as AnticheatConfig;
  const template = padded.checks.ScaffoldA;
  padded.checks = {};
  for (let i = 0; i < count; i++) {
    padded.checks[`Check${String(i).padStart(2, '0')}`] = { ...template };
  }
  return padded;
}

describe('renderOverview', () => {
  it('shows at most CHECKS_PER_PAGE checks per page', () => {
    const many = withChecks(CHECKS_PER_PAGE + 3);
    const page1 = plain(renderOverview(many, 1));
    const shown = Object.keys(many.checks).filter(n => page1.includes(n));
    expect(shown).toHaveLength(CHECKS_PER_PAGE);
  });

  it('spreads every check across its pages', () => {
    const many = withChecks(CHECKS_PER_PAGE + 3);
    const all = [renderOverview(many, 1), renderOverview(many, 2)].map(plain).join('');
    for (const name of Object.keys(many.checks)) {
      expect(all).toContain(name);
    }
    expect(pageCount(many)).toBe(2);
  });

  it('fits the shipped checks on a single page', () => {
    expect(pageCount(cfg)).toBe(1);
    const page1 = plain(renderOverview(cfg, 1));
    for (const name of Object.keys(cfg.checks)) expect(page1).toContain(name);
  });

  it('clamps out-of-range pages instead of rendering an empty menu', () => {
    const many = withChecks(CHECKS_PER_PAGE + 3);
    expect(plain(renderOverview(many, 99))).toBe(plain(renderOverview(many, 2)));
    expect(plain(renderOverview(many, 0))).toBe(plain(renderOverview(many, 1)));
  });

  it('offers a toggle and a detail link for each listed check', () => {
    const cmds = commands(renderOverview(cfg, 1));
    expect(cmds).toContain('/proxal ac set ScaffoldA enabled toggle 1');
    expect(cmds).toContain('/proxal ac config ScaffoldA');
  });

  it('shows the global status and a link to the global page', () => {
    const cmds = commands(renderOverview(cfg, 1));
    expect(cmds).toContain('/proxal ac off');
    expect(cmds).toContain('/proxal ac config global');
  });

  it('renders page navigation only where a neighbouring page exists', () => {
    const many = withChecks(CHECKS_PER_PAGE + 3);
    expect(commands(renderOverview(many, 1))).toContain('/proxal ac config 2');
    expect(commands(renderOverview(many, 1))).not.toContain('/proxal ac config 0');
    expect(commands(renderOverview(many, 2))).toContain('/proxal ac config 1');
    expect(commands(renderOverview(many, 2))).not.toContain('/proxal ac config 3');
  });
});

describe('renderCheck', () => {
  it('renders a stepper for every adjustable field', () => {
    const cmds = commands(renderCheck(cfg, 'ScaffoldA')!);
    expect(cmds).toContain('/proxal ac set ScaffoldA vl up');
    expect(cmds).toContain('/proxal ac set ScaffoldA vl down');
    expect(cmds).toContain('/proxal ac set ScaffoldA cooldownMs up');
    expect(cmds).toContain('/proxal ac set ScaffoldA alertBuffer down');
    expect(cmds).toContain('/proxal ac set ScaffoldA autoWdr toggle');
    expect(cmds).toContain('/proxal ac set ScaffoldA enabled toggle');
  });

  it('returns to the overview page the check is listed on', () => {
    const many = withChecks(CHECKS_PER_PAGE + 3);
    const [first] = Object.keys(many.checks);
    const onPageTwo = Object.keys(many.checks)[CHECKS_PER_PAGE];
    expect(commands(renderCheck(many, first)!)).toContain('/proxal ac config 1');
    expect(commands(renderCheck(many, onPageTwo)!)).toContain('/proxal ac config 2');
  });

  it('shows the current values', () => {
    const text = plain(renderCheck(cfg, 'ScaffoldA')!);
    expect(text).toContain('ScaffoldA');
    expect(text).toContain('10');
  });

  it('exposes runCheckOnSelf only where the check declares it', () => {
    expect(commands(renderCheck(cfg, 'ScaffoldA')!)).toContain('/proxal ac set ScaffoldA runCheckOnSelf toggle');
    delete cfg.checks.ScaffoldA.runCheckOnSelf;
    expect(commands(renderCheck(cfg, 'ScaffoldA')!)).not.toContain('/proxal ac set ScaffoldA runCheckOnSelf toggle');
  });

  it('exposes maxPlacesPerSecond only for FastPlaceA', () => {
    expect(commands(renderCheck(cfg, 'FastPlaceA')!)).toContain('/proxal ac set FastPlaceA maxPlacesPerSecond up');
    expect(commands(renderCheck(cfg, 'ScaffoldA')!)).not.toContain('/proxal ac set ScaffoldA maxPlacesPerSecond up');
  });

  it('returns null for an unknown check', () => {
    expect(renderCheck(cfg, 'Nope')).toBeNull();
  });
});

describe('renderGlobal', () => {
  it('renders every global field', () => {
    const cmds = commands(renderGlobal(cfg));
    expect(cmds).toContain('/proxal ac set global gracePeriodMs up');
    expect(cmds).toContain('/proxal ac set global rateLimit.enabled toggle');
    expect(cmds).toContain('/proxal ac set global rateLimit.maxAlerts up');
    expect(cmds).toContain('/proxal ac set global rateLimit.timeWindowMs down');
    expect(cmds).toContain('/proxal ac set global autoWdr.enabled toggle');
    expect(cmds).toContain('/proxal ac set global autoWdr.maxPerPlayerPerSession up');
    expect(cmds).toContain('/proxal ac config 1');
  });
});

describe('applyStep', () => {
  it('walks a value up and down its ladder', () => {
    expect(applyStep(cfg, 'ScaffoldA', 'vl', 'up')).toBe(true);
    expect(cfg.checks.ScaffoldA.vl).toBe(15);
    applyStep(cfg, 'ScaffoldA', 'vl', 'down');
    expect(cfg.checks.ScaffoldA.vl).toBe(10);
  });

  it('clamps at both ends of the ladder', () => {
    cfg.checks.ScaffoldA.vl = 50;
    applyStep(cfg, 'ScaffoldA', 'vl', 'up');
    expect(cfg.checks.ScaffoldA.vl).toBe(50);
    cfg.checks.ScaffoldA.vl = 3;
    applyStep(cfg, 'ScaffoldA', 'vl', 'down');
    expect(cfg.checks.ScaffoldA.vl).toBe(3);
  });

  it('snaps a hand-edited off-ladder value to the neighbouring rung', () => {
    cfg.checks.ScaffoldA.vl = 12;
    applyStep(cfg, 'ScaffoldA', 'vl', 'up');
    expect(cfg.checks.ScaffoldA.vl).toBe(15);
    cfg.checks.ScaffoldA.vl = 12;
    applyStep(cfg, 'ScaffoldA', 'vl', 'down');
    expect(cfg.checks.ScaffoldA.vl).toBe(10);
  });

  it('toggles booleans', () => {
    applyStep(cfg, 'ScaffoldA', 'enabled', 'toggle');
    expect(cfg.checks.ScaffoldA.enabled).toBe(false);
    applyStep(cfg, 'ScaffoldA', 'autoWdr', 'toggle');
    expect(cfg.checks.ScaffoldA.autoWdr).toBe(true);
  });

  it('steps nested global fields', () => {
    applyStep(cfg, 'global', 'rateLimit.maxAlerts', 'up');
    expect(cfg.rateLimit.maxAlerts).toBe(30);
    applyStep(cfg, 'global', 'autoWdr.enabled', 'toggle');
    expect(cfg.autoWdr.enabled).toBe(true);
    applyStep(cfg, 'global', 'gracePeriodMs', 'down');
    expect(cfg.gracePeriodMs).toBe(2000);
  });

  it('refuses unknown targets and fields', () => {
    expect(applyStep(cfg, 'Nope', 'vl', 'up')).toBe(false);
    expect(applyStep(cfg, 'ScaffoldA', 'nonsense', 'up')).toBe(false);
    expect(applyStep(cfg, 'global', 'checks', 'up')).toBe(false);
  });

  it('defaults an undefined optional field before stepping it', () => {
    delete cfg.checks.FastPlaceA.maxPlacesPerSecond;
    expect(applyStep(cfg, 'FastPlaceA', 'maxPlacesPerSecond', 'up')).toBe(true);
    expect(typeof cfg.checks.FastPlaceA.maxPlacesPerSecond).toBe('number');
  });
});
