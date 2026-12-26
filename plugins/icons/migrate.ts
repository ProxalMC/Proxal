import type { Migration } from '../../src/plugin/PluginManager';
import { DEFAULT_TAG_ICONS } from './TagIcons';

const migrate: Migration = (old, readConfig) => {
  const { tagIcons = true, iconsInstalled = false } = Object(old['blacklist']) as { tagIcons?: boolean; iconsInstalled?: boolean };
  // The file used to name every icon, most of them as they come.
  const glyphs = Object.entries(readConfig('tag-icons'))
    .filter(([name, glyph]) => typeof glyph === 'string' && glyph !== DEFAULT_TAG_ICONS[name])
    .map(([name, glyph]) => (glyph ? { name, glyph } : { name }));
  return { enabled: tagIcons, settings: { installed: iconsInstalled, glyphs } };
};
export default migrate;
