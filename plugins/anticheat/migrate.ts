import type { Migration } from '../../src/plugin/PluginManager';

const migrate: Migration = (old) => {
  const { enabled = true, ...settings } = Object(old['anticheat']) as { enabled?: boolean };
  return { enabled, settings };
};
export default migrate;
