import type { Migration } from '../../src/plugin/PluginManager';

const migrate: Migration = ({ aliases }) => ({ enabled: true, ...(Array.isArray(aliases) ? { settings: { aliases } } : {}) });
export default migrate;
