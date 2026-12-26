import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_TAG_ICONS, glyphFor } from '../plugins/icons/TagIcons';
import migrate from '../plugins/icons/migrate';

describe('defaults', () => {
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'icons', 'icons.txt'), 'utf8');

  // A mismatch renders a blank cell, which is invisible rather than obviously broken.
  it('maps each name to the codepoint its icon is baked at', () => {
    const baked: Record<string, string> = {};
    for (const [, names, codepoint] of source.matchAll(/^(\S+) ([0-9A-F]{4})$/gm)) {
      for (const name of names!.split(',')) baked[name] = String.fromCodePoint(parseInt(codepoint!, 16));
    }
    expect(baked).toEqual(DEFAULT_TAG_ICONS);
  });

  it('ships a pack built from the current icons', () => {
    const zip = fs.readFileSync(path.join(root, 'plugins', 'icons', 'proxal-icons.zip'));
    expect(zip.includes(source), 'run python3 tools/build-font-page.py').toBe(true);
    // OptiFine looks here first, in every pack: one of the player's own would win.
    expect(zip.includes('assets/minecraft/mcpatcher/font/unicode_page_34.png')).toBe(true);
  });

  it('lists the icons for 1.13 and later in the cells they are drawn in, and nothing else', () => {
    const file = path.join('assets', 'minecraft', 'font', 'default.json');
    const json = fs.readFileSync(path.join(root, 'resourcepack', file), 'utf8');
    expect(fs.readFileSync(path.join(root, 'plugins', 'icons', 'proxal-icons.zip')).includes(json), 'run python3 tools/build-font-page.py').toBe(true);
    const { providers: [page] } = JSON.parse(json) as { providers: [{ file: string; chars: string[] }] };
    expect(page.file).toBe('minecraft:font/unicode_page_34.png');
    expect(page.chars.map(row => row.length)).toEqual(Array(16).fill(16));
    const cells = [...page.chars.join('')].flatMap((char, cell) => (char === '\0' ? [] : [[char, 0x3400 + cell]]));
    expect(cells).toEqual([...new Set(Object.values(DEFAULT_TAG_ICONS))].sort().map(char => [char, char.codePointAt(0)]));
  });

  it('gives the dashboard the current icons', () => {
    const css = fs.readFileSync(path.join(root, 'dashboard', 'design', 'icons.css'), 'utf8');
    expect(css, 'run python3 tools/build-font-page.py').toContain(createHash('sha256').update(source).digest('hex'));
    for (const name of Object.keys(DEFAULT_TAG_ICONS)) expect(css).toContain(`.icon-${name === '?' ? 'unknown' : name}`);
  });

  it('takes a character of the player instead, and none for an icon that is off', () => {
    const own = [{ name: 'SL', glyph: 'x' }, { name: 'CC' }];
    expect(glyphFor('SL', own)).toBe('x');
    expect(glyphFor('CC', own)).toBeNull();
    expect(glyphFor('beds', own)).toBe(DEFAULT_TAG_ICONS['beds']);
    expect(glyphFor('nothing', own)).toBeNull();
  });

  it('takes over from the old file what the player changed in it', () => {
    const file = { ...DEFAULT_TAG_ICONS, SL: 'x', CC: '' };
    expect(migrate({ blacklist: { tagIcons: false, iconsInstalled: true } }, () => file)).toEqual({
      enabled: false, settings: { installed: true, glyphs: [{ name: 'SL', glyph: 'x' }, { name: 'CC' }] },
    });
    expect(migrate({}, () => ({}))).toEqual({ enabled: true, settings: { installed: false, glyphs: [] } });
  });

  it('uses codepoints that survive Unicode normalisation', () => {
    // CJK Compatibility Ideographs (U+F900+) decompose under NFC — U+F900 turns
    // into U+8C48 the moment an editor or tool touches the file, silently
    // pointing the config at a codepoint the resource pack never baked. CJK
    // Extension A has no decomposition, so it survives a round trip.
    for (const [code, glyph] of Object.entries(DEFAULT_TAG_ICONS)) {
      expect(glyph.normalize('NFC'), `badge code ${code}`).toBe(glyph);
      expect(glyph.normalize('NFD'), `badge code ${code}`).toBe(glyph);
    }
  });
});
