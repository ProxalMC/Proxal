import { describe, it, expect, beforeEach } from 'vitest';
import { ChatComponent } from '../src/core/MenuUi';
import { applyStep, renderSection, SECTIONS } from '../plugins/blacklist/ConfigMenu';
import { BlacklistConfig } from '../plugins/blacklist/types';
import { defaultsOf } from './helpers/plugin';

/** Every section of the menu, in order — what the old one-screen menu showed. */
function renderMenu(c: BlacklistConfig): ChatComponent[] {
  return SECTIONS.flatMap(section => renderSection(c, section));
}

let cfg: BlacklistConfig;

beforeEach(() => {
  cfg = defaultsOf<BlacklistConfig>('blacklist');
});

describe('renderMenu', () => {
  it('shows which keys are set and wires every button to /proxal bl', () => {
    cfg.urchinApiKey = 'x';
    const rendered = renderMenu(cfg);
    const text = rendered.map(part => part.text).join('');

    expect(text).toContain('Urchin key');
    expect(text).toContain('[set]');
    expect(text).toContain('[not set]');

    const commands = rendered
      .map(part => part.clickEvent?.value)
      .filter((value): value is string => value !== undefined);
    expect(commands.length).toBeGreaterThan(0);
    const navigation = ['/proxal', '/proxal bl config', '/proxal menu close'];
    expect(commands.filter(value => !navigation.includes(value)).every(value => value.startsWith('/proxal bl '))).toBe(true);
  });
});

describe('applyStep', () => {
  it('toggles nested booleans', () => {
    expect(applyStep(cfg, 'alerts.sound', 'toggle')).toBe(true);
    expect(cfg.alerts.sound).toBe(false);

    expect(applyStep(cfg, 'partyChat.enabled', 'toggle')).toBe(true);
    expect(cfg.partyChat.enabled).toBe(true);
  });

  it('toggles chatTags', () => {
    expect(applyStep(cfg, 'chatTags', 'toggle')).toBe(true);
    expect(cfg.chatTags).toBe(false);
  });

  it('steps a numeric field along its ladder and stops at the ends', () => {
    cfg.alerts.delayMs = 0;
    expect(applyStep(cfg, 'alerts.delayMs', 'down')).toBe(true);
    expect(cfg.alerts.delayMs).toBe(0);

    applyStep(cfg, 'alerts.delayMs', 'up');
    expect(cfg.alerts.delayMs).toBe(250);
  });

  it('snaps a hand-edited value onto the nearest rung', () => {
    cfg.cacheTtlMs = 200_000;
    applyStep(cfg, 'cacheTtlMs', 'up');
    expect(cfg.cacheTtlMs).toBe(300_000);
  });

  it('rejects the wrong kind of change and unknown fields', () => {
    expect(applyStep(cfg, 'alerts.enabled', 'up')).toBe(false);
    expect(applyStep(cfg, 'cacheTtlMs', 'toggle')).toBe(false);
    expect(applyStep(cfg, 'nonsense', 'toggle')).toBe(false);
    expect(applyStep(cfg, 'alerts.nonsense.deep', 'toggle')).toBe(false);
  });
});
