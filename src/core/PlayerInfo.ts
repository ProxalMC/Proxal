/** The 1.8 player_info action varint, for servers or replays that still send it raw. */
const ACTIONS = ['add_player', 'update_game_mode', 'update_latency', 'update_display_name', 'remove_player'];

/**
 * protodef's `mapper` resolves the varint to its name when reading, and expects
 * the same name back when writing: sending the number throws.
 */
export function playerInfoAction(raw: unknown): unknown {
  return typeof raw === 'number' ? ACTIONS[raw] : raw;
}
