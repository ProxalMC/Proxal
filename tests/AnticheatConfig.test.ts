import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CHECKS } from '../plugins/anticheat/checks';
import migrate from '../plugins/anticheat/migrate';
import type { AnticheatConfig } from '../plugins/anticheat/types';
import { parseSchema, withDefaults } from '../src/plugin/Schema';
import { PLUGINS, defaultsOf } from './helpers/plugin';

const DEFAULTS = defaultsOf<AnticheatConfig>('anticheat');

describe('anticheat config', () => {
  it('the defaults carry the shipped checks', () => {
    const names = Object.keys(DEFAULTS.checks);
    expect(names).toEqual(['ScaffoldA', 'FastPlaceA']);
  });

  it('autoWdr is disabled by default, globally and per check', () => {
    expect(DEFAULTS.autoWdr.enabled).toBe(false);
    for (const check of Object.values(DEFAULTS.checks)) {
      expect(check.autoWdr).toBe(false);
    }
  });

  it('ships every check enabled', () => {
    const disabled = Object.entries(DEFAULTS.checks)
      .filter(([, c]) => !c.enabled)
      .map(([n]) => n);
    expect(disabled).toEqual([]);
  });

  it('keeps what an older config changed, and fills the rest', () => {
    const { settings, enabled } = migrate({ anticheat: { enabled: false, checks: { ScaffoldA: { vl: 3 } } } }, () => ({}))!;
    expect(enabled).toBe(false);
    expect(settings).not.toHaveProperty('enabled');
    const schema = parseSchema(JSON.parse(fs.readFileSync(path.join(PLUGINS, 'anticheat', 'config.schema.json'), 'utf8')));
    const cfg = withDefaults(schema, settings!) as unknown as AnticheatConfig;
    expect(cfg.checks.ScaffoldA.vl).toBe(3);
    expect(cfg.checks.ScaffoldA.enabled).toBe(true);
    expect(cfg.checks.FastPlaceA.vl).toBe(10);
  });
});

describe('check registry', () => {
  it('every registered check has a config entry and vice versa', () => {
    const registered = CHECKS.map(c => c.name).sort();
    const configured = Object.keys(DEFAULTS.checks).sort();
    expect(registered).toEqual(configured);
  });

  it('check names are unique', () => {
    expect(new Set(CHECKS.map(c => c.name)).size).toBe(CHECKS.length);
  });
});
