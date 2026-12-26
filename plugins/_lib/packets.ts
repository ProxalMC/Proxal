import type { PluginApi } from '../../src/plugin/api';

/** What a feature listens on. No more than that, so that a test can hand in a bus of its own. */
export interface Packets {
  on(...args: Parameters<PluginApi['packets']['on']>): unknown;
}
