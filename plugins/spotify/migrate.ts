import type { Migration } from '../../src/plugin/PluginManager';

const migrate: Migration = (old) => {
  const { enabled = false, ...settings } = Object(old['spotify']) as { enabled?: boolean };
  return { enabled, settings };
};
export default migrate;
