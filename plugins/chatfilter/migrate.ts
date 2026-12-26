import type { Migration } from '../../src/plugin/PluginManager';

const migrate: Migration = ({ chat }) => {
  const { filters } = Object(chat) as { filters?: unknown };
  return Array.isArray(filters) && filters.length > 0 ? { enabled: true, settings: { filters } } : { enabled: false };
};
export default migrate;
