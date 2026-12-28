import { beforeEach, describe, expect, it, vi } from 'vitest';
import Sqlite from 'better-sqlite3';
import { BedwarsEngine } from '../plugins/bedwars/BedwarsEngine';
import { GameHistory, GameRecorder, modeName } from '../plugins/bedwars/GameHistory';
import type { BedwarsConfig } from '../plugins/bedwars/types';
import type { TeamState } from '../src/types/state';
import { defaultsOf } from './helpers/plugin';

const RULE = '▬'.repeat(64);
const START = [RULE, '                                  Bed Wars', '', '     Protect your bed and destroy the enemy beds.', '', RULE];
const LOCRAW = '{"server":"mini69CW","gametype":"BEDWARS","mode":"BEDWARS_EIGHT_ONE","map":"Yue"}';
const banner = (winner: string): string[] => [RULE, '                                  Bed Wars', '', `          ${winner}`, '',
  '                     1st Killer - [MVP+] MeMain - 4', '                     2nd Killer - [MVP+] RedOne - 4', '', RULE];
/** What Hypixel wrote in a real game, with other names. */
const GAME = [
  'RedOne fell into the void.',
  'You purchased Wool',
  'RedOne was killed by BlueOne.',
  'BED DESTRUCTION > Green Bed was bed #1,344 destroyed by YellowOne!',
  'WhiteOne was knocked into the void by MeMain.',
  '+2 Slumber Tickets (Kill)',
  '\nBED DESTRUCTION > White Bed was bed #2,563 destroyed by MeMain!\n',
  "GrayOne was PinkOne's final #2,632. FINAL KILL!",
  'TEAM ELIMINATED > Gray Team has been eliminated!',
  "WhiteOne was MeMain's final #4,717. FINAL KILL!",
  '+8 tokens! (Triple Coins + EXP) (Final Kill)',
  'BED DESTRUCTION > Your Bed was stuffed with tissue paper by GreenOne!',
  'BED DESTRUCTION > Pink Bed was bed #2,564 destroyed by MeMain!',
  "PinkOne was MeMain's final #4,718. FINAL KILL!",
  'MeMain purchased Sharpened Swords',
  'BED DESTRUCTION > Red Bed was bed #2,565 destroyed by MeMain!',
  "Contents of GreenOne's Ender Chest have been dropped into their fountain.",
  "GreenOne was MeMain's final #4,719. FINAL KILL!",
  'GreenOne: MeMain is good.',
  "MeMain was RedOne's final #3,530. FINAL KILL!",
  'You have been eliminated!',
];
const AFTER = ['TEAM ELIMINATED > Aqua Team has been eliminated!', '[MVP+] RedOne: gg', `${RULE}\n                            Reward Summary\n\n   You earned\n     • 549 Bed Wars Tokens`];
const PREGAME = ['§712/27/26  §8m69🍫CW', 'Map: §aYue', 'Players: §a8/8', 'Mode: §aSolo'];
const INGAME = ['§712/27/26  §8m69🍫CW', '§cR §fRed§f: §a🐍§a§l✓', '§bA §fAqua§f: §a👾§a§l✓§7 YOU'];

let config: BedwarsConfig;
let history: GameHistory;
let engine: BedwarsEngine;
let sidebar: string[];
let title: string;
let names: string[];
let worldChange: () => void;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 27, 13, 24, 44) });
  config = { ...defaultsOf<BedwarsConfig>('bedwars'), autoWho: false };
  sidebar = [];
  title = '§e§lBED WARS';
  names = ['MeMain', 'RedOne', 'BlueOne', 'GreenOne', 'WhiteOne', 'PinkOne', 'GrayOne', 'YellowOne'];
  history = new GameHistory(new Sqlite(':memory:'));
  startEngine();
  return () => { vi.useRealTimers(); };
});

function startEngine(): void {
  const view = {
    getSelfName: () => 'MeMain',
    getTeams: () => new Map(names.map(name => [name, { name, members: new Set([name]) } as TeamState])),
    getSidebarLines: () => sidebar,
    getSidebarTitle: () => title,
  };
  engine = new BedwarsEngine({
    ...view, getConfig: () => config, stats: {} as never, sendChat: () => {}, sendCommand: () => {}, log: { error: () => {}, debug: () => {} },
    recorder: new GameRecorder({ ...view, last: () => history.latest(1)[0], save: game => history.save(game) }),
  });
  let dimension = 0;
  const handlers: Record<string, (event: { data: object }) => void> = {};
  engine.subscribe({ on: (_: string, name: string, handler: never) => { handlers[name] = handler; } } as never);
  engine.start();
  worldChange = () => handlers['respawn']!({ data: { dimension: dimension = dimension ? 0 : 1 } });
}

const say = (lines: string[]): void => lines.forEach(line => engine.handleLine(line));
const beat = (lines: string[]): void => { sidebar = lines; engine.actionbarSegment(); };
const minutes = (n: number): void => { vi.setSystemTime(Date.now() + n * 60_000); };
const saved = () => history.latest(50);
function begin(max = 8): void {
  engine.handleLine(`MeMain has joined (2/${max})!`);
  beat(PREGAME);
  say(START);
  beat(INGAME);
}

const COUNTS = { kills: 1, finals: 3, beds: 3, deaths: 0 };

describe('a game that was played to its end', () => {
  it.each([['line by line', (lines: string[]) => lines], ['in one message', (lines: string[]) => [lines.join('\n')]]])('is written down once, with the banner %s', (_, pack) => {
    engine.handleLine('MeMain has joined (2/8)!');
    engine.handleLine(LOCRAW);
    say(START);
    beat(INGAME);
    say(GAME);
    vi.setSystemTime(new Date(2026, 11, 27, 13, 31, 40));
    say(pack(banner('Red - [MVP+] RedOne')));
    say(AFTER);
    beat(INGAME);
    worldChange();
    expect(saved()).toEqual([{
      id: 1, started: +new Date(2026, 11, 27, 13, 24, 44), ended: +new Date(2026, 11, 27, 13, 31, 40), server: 'm69CW',
      result: 'lost', mode: 'Solo', map: 'Yue', ...COUNTS, finalDeath: true, finalKiller: 'RedOne', winner: 'Red',
    }]);
  });

  it('takes mode and map from the sidebar when nobody asked /locraw', () => {
    begin();
    say(banner('Red - RedOne'));
    expect(saved()).toMatchObject([{ mode: 'Solo', map: 'Yue' }]);
  });

  it('is won by name, and by team', () => {
    begin(16);
    say(banner('Aqua - [VIP] Mate, [MVP+] MeMain'));
    worldChange();
    begin(16);
    say(banner('Aqua - [VIP] Mate, SomeNick'));
    expect(saved().map(game => game.result)).toEqual(['won', 'won']);
  });

  it('counts own deaths, but neither a lost connection nor an invitation', () => {
    begin();
    say(['MeMain fell into the void.', 'MeMain was killed by RedOne.', 'MeMain disconnected.', 'MeMain reconnected.',
      'MeMain invited Alice to the party! They have 60 seconds to accept.', 'MeMain disconnected. FINAL KILL!']);
    say(banner('Red - RedOne'));
    expect(saved()).toMatchObject([{ deaths: 2, finalDeath: true, finalKiller: null }]);
  });
});

describe('what players type', () => {
  it('neither counts nor ends the game', () => {
    begin();
    say(['Party > [MVP+] Alice: nice one MeMain.', 'Guild > Alice: gg MeMain.', 'From [VIP] Alice: hi MeMain.', "Contents of MeMain's Ender Chest have been dropped into their fountain.",
      'RedOne: Winner!', '[MVP+] RedOne: 1st Killer']);
    expect(engine.getPhase()).toBe('ingame');
    say(['RedOne was killed by MeMain.', ...banner('Aqua - MeMain')]);
    expect(saved()).toMatchObject([{ result: 'won', kills: 1, finals: 0, deaths: 0 }]);
  });

  it('does not start one', () => {
    engine.handleLine('Alice: Protect your bed and destroy the enemy beds');
    worldChange();
    expect(engine.getPhase()).toBe('lobby');
    expect(saved()).toEqual([]);
  });
});

describe('a game that was left', () => {
  it('is lost once the own team is out, and open before that', () => {
    begin();
    worldChange();
    begin();
    say(['MeMain fell into the void. FINAL KILL!', 'TEAM ELIMINATED > Aqua Team has been eliminated!']);
    worldChange();
    expect(saved().map(game => game.result)).toEqual(['lost', 'left']);
  });

  it('goes on in the same entry after /rejoin', () => {
    begin();
    engine.handleLine('RedOne was killed by MeMain.');
    minutes(2);
    worldChange();
    beat([]);
    expect(saved()).toMatchObject([{ result: 'left', kills: 1 }]);

    minutes(1);
    worldChange();
    beat(INGAME);
    engine.handleLine('RedOne was killed by MeMain.');
    minutes(2);
    say(banner('Aqua - MeMain'));
    const games = saved();
    expect(games).toMatchObject([{ id: 1, result: 'won', mode: 'Solo', map: 'Yue', kills: 2 }]);
    expect(games[0]!.ended - games[0]!.started!).toBe(5 * 60_000);
  });

  it('does not go on in one from another server, and has no numbers then', () => {
    begin();
    worldChange();
    beat([]);
    beat(['12/27/26  m1A', ...INGAME.slice(1)]);
    engine.handleLine('RedOne was killed by MeMain.');
    say(banner('Red - RedOne'));
    expect(saved()).toMatchObject([{ result: 'lost', started: null, kills: null, deaths: null }, { result: 'left', kills: 0 }]);
  });

  it('is kept when the plugin is switched off, and goes on when it is on again', () => {
    begin();
    engine.stop();
    expect(saved()).toMatchObject([{ result: 'left' }]);
    startEngine();
    beat(INGAME);
    say(banner('Red - RedOne'));
    expect(saved()).toMatchObject([{ result: 'lost', kills: 0 }]);
  });
});

describe('what is not written down', () => {
  it('a private game, however it ends', () => {
    begin(4);
    expect(engine.isPrivateGame()).toBe(true);
    worldChange();
    begin(4);
    say(banner('Red - RedOne'));
    config.disableInPrivateGames = false;
    begin(4);
    engine.stop();
    expect(saved()).toEqual([]);
  });

  it('a game of something else', () => {
    title = '§e§lDUELS';
    begin();
    worldChange();
    expect(saved()).toEqual([]);
  });

  it('numbers under a nick, but still who won', () => {
    names = ['SomeNick', 'RedOne'];
    begin();
    say(['RedOne was killed by SomeNick.', 'SomeNick fell into the void.']);
    say(banner('Aqua - SomeNick'));
    expect(saved()).toMatchObject([{ result: 'won', kills: null, finals: null, beds: null, deaths: null }]);
  });
});

it('starts at once when the sidebar is faster than the banner', () => {
  engine.handleLine('MeMain has joined (2/8)!');
  beat(INGAME);
  say(START);
  say(banner('Red - RedOne'));
  expect(saved()).toMatchObject([{ started: Date.now(), kills: 0 }]);
});

it.each([
  ['BEDWARS_EIGHT_TWO', 'Doubles'], ['BEDWARS_FOUR_THREE', '3v3v3v3'], ['BEDWARS_FOUR_FOUR', '4v4v4v4'], ['BEDWARS_TWO_FOUR', '4v4'],
  ['BEDWARS_EIGHT_TWO_RUSH', 'Doubles Rush'], ['BEDWARS_CASTLE', 'Castle'],
])('calls %s %s', (mode, name) => expect(modeName(mode)).toBe(name));
