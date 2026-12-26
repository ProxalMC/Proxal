import type { Migration } from '../../src/plugin/PluginManager';

// The old switch only covered the chat syncing, and stays a setting: /accept worked without it.
const migrate: Migration = old => ({ enabled: true, settings: Object(old['party']) as Record<string, unknown> });
export default migrate;
