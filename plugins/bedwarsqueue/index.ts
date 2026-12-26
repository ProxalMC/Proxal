import type { Plugin, PluginApi } from '../../src/plugin/api';

/** What Hypixel's /play calls each mode. The manifest has the other names of these commands. */
const MODES: Record<string, string> = {
  solos: 'bedwars_eight_one',
  duos: 'bedwars_eight_two',
  threes: 'bedwars_four_three',
  fours: 'bedwars_four_four',
  capture: 'bedwars_capture',
  rushduos: 'bedwars_eight_two_rush',
  rushfours: 'bedwars_four_four_rush',
  ultimateduos: 'bedwars_eight_two_ultimate',
  ultimatefours: 'bedwars_four_four_ultimate',
  castles: 'bedwars_castle',
  '4v4': 'bedwars_two_four',
  voidlessduos: 'bedwars_eight_two_voidless',
  voidlessfours: 'bedwars_four_four_voidless',
  armedduos: 'bedwars_eight_two_armed',
  armedfours: 'bedwars_four_four_armed',
  luckyduos: 'bedwars_eight_two_lucky',
  luckyfours: 'bedwars_four_four_lucky',
};

export default class BedwarsQueue implements Plugin {
  onEnable(api: PluginApi): void {
    for (const [name, mode] of Object.entries(MODES)) api.commands.on(`/${name}`, () => api.server.command(`/play ${mode}`));
  }
}
