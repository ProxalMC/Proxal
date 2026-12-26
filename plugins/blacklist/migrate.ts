import type { Migration } from '../../src/plugin/PluginManager';

const migrate: Migration = (old) => {
  const { enabled = true, ...settings } = Object(old['blacklist']) as { enabled?: boolean; tagIcons?: boolean; iconsInstalled?: boolean };
  // The icons are a plugin of their own.
  delete settings.tagIcons;
  delete settings.iconsInstalled;
  return { enabled, settings };
};
export default migrate;
