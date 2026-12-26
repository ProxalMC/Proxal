import { describe, it, expect } from 'vitest';
import { BlacklistTag } from '../plugins/blacklist/types';
import { buildAlert, buildPartyMessage, formatBadges } from '../plugins/blacklist/Tags';

const SL = '豈';

function tag(overrides: Partial<BlacklistTag> = {}): BlacklistTag {
  return {
    source: 'seraph',
    display: 'Legit Sniper',
    icon: 'SL',
    color: 'c',
    priority: 1,
    reason: 'sniped in lobby',
    addedBy: 'someone',
    addedAt: null,
    expiresAt: null,
    listType: null,
    ...overrides,
  };
}

/** Stands in for the resource-pack mapping; only SL is mapped. */
const glyphs = (icon: string): string | null => (icon === 'SL' ? SL : null);

describe('formatBadges', () => {
  it('renders a mapped icon as a bare glyph, keeping its colour', () => {
    expect(formatBadges([tag()], glyphs)).toBe(`§c${SL}§r`);
  });

  it('leaves an unmapped icon as the bracketed ASCII code', () => {
    expect(formatBadges([tag({ icon: 'RN', color: '7' })], glyphs)).toBe('§8[§7RN§8]§r');
  });

  it('falls back to ASCII for every icon when no lookup is supplied', () => {
    expect(formatBadges([tag()])).toBe('§8[§cSL§8]§r');
  });
});

// Glyphs are resource-pack codepoints that only this client can render. Anything
// that can reach Hypixel must stay ASCII, or the server sees stray CJK.
describe('text that can travel upstream', () => {
  it('shows the glyph in the alert badge but not in its suggested command', () => {
    const components = buildAlert('Notch', [tag()], Date.now(), glyphs);

    const badge = components.find(c => c.clickEvent)!;
    expect(badge.text).toContain(SL);
    expect(badge.clickEvent!.value).not.toContain(SL);
    expect(badge.clickEvent!.value).toContain('[SL]');
  });

  it('keeps the party message ASCII', () => {
    expect(buildPartyMessage('Notch', [tag()])).toBe('Notch [SL] sniped in lobby');
  });
});
