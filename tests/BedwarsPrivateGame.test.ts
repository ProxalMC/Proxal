import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BedwarsEngine } from '../plugins/bedwars/BedwarsEngine';
import {
  isPlayerAuthored, isPrivateGameLine, messageAnnouncesPrivateGame,
} from '../plugins/bedwars/PrivateGame';
import { BedwarsConfig, BedwarsStats, PlayerStats } from '../plugins/bedwars/types';
import { defaultsOf } from './helpers/plugin';
import { TeamState } from '../src/types/state';
import { PacketBus } from '../src/core/PacketBus';

function statsFor(username: string): BedwarsStats {
  return {
    nicked: false, uuid: username, username,
    stars: 150,
    finalKills: 100, finalDeaths: 50, fkdr: 2,
    wins: 50, losses: 50, wlr: 1,
    bedsBroken: 40, bedsLost: 40, bblr: 1,
    kills: 200, deaths: 200, kdr: 1,
    winstreak: null,
  };
}

class FakeStats {
  lookups: string[] = [];

  async lookup(username: string): Promise<PlayerStats> {
    this.lookups.push(username);
    return statsFor(username);
  }

  async lookupMany(usernames: string[]): Promise<Map<string, PlayerStats>> {
    const out = new Map<string, PlayerStats>();
    for (const name of usernames) out.set(name, await this.lookup(name));
    return out;
  }

  clearCache(): void { /* not used here */ }
}

let config: BedwarsConfig;
let stats: FakeStats;
let refreshed: number;
let sent: string[];
let commands: string[];
let sidebar: string[];
let title: string;
let engine: BedwarsEngine;

const SIDEBAR_INGAME = [
  '§aBed Wars',
  '§cR §fRed§f: §a✓',
  '§9B §fBlue§f: §a✓ §7YOU',
];

beforeEach(() => {
  vi.useFakeTimers();
  config = defaultsOf<BedwarsConfig>('bedwars');
  config.lobbyStats = true;
  stats = new FakeStats();
  refreshed = 0;
  sent = [];
  commands = [];
  sidebar = [];
  title = '§e§lBED WARS';

  engine = new BedwarsEngine({
    getConfig: () => config,
    stats: stats as never,
    sendChat: (lines) => sent.push(...lines),
    sendCommand: (command) => commands.push(command),
    getTeams: () => new Map<string, TeamState>(),
    getSelfName: () => 'MeMain',
    log: { error: () => { /* ignored */ }, debug: () => { /* ignored */ } },
    refreshTab: () => { refreshed++; return true; },
    getSidebarLines: () => sidebar,
    getSidebarTitle: () => title,
  });
  engine.start();
});

describe('private game detection', () => {
  it('recognises the server banner', () => {
    expect(isPrivateGameLine('§eThis is a private game!')).toBe(true);
    expect(messageAnnouncesPrivateGame('§9§m----\n§eYou are the host of this game\n§9§m----')).toBe(true);
  });

  it('ignores a player saying it in chat', () => {
    expect(isPlayerAuthored('[MVP+] Alice: lets do a private game')).toBe(true);
    expect(isPrivateGameLine('[MVP+] Alice: lets do a private game')).toBe(false);
    expect(isPrivateGameLine('Party > Alice » private game?')).toBe(false);
    expect(isPrivateGameLine('From Alice: private game')).toBe(false);
  });

  it('leaves a normal game alone', () => {
    expect(isPrivateGameLine('Protect your bed and destroy the enemy beds.')).toBe(false);
    expect(isPrivateGameLine('Alice has joined (2/16)!')).toBe(false);
  });

  it('picks up an extra marker from the config', () => {
    expect(isPrivateGameLine('§eCustom game lobby')).toBe(false);
    expect(isPrivateGameLine('§eCustom game lobby', ['custom game'])).toBe(true);
  });
});

describe('the engine in a private game', () => {
  it('does not fire the automatic /who', () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    vi.advanceTimersByTime(10_000);

    expect(engine.isPrivateGame()).toBe(true);
    expect(engine.isSuppressed()).toBe(true);
    expect(commands).toEqual([]);
  });

  it('still tracks the phase, so the state stays right', () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Alice has joined (2/16)!');
    expect(engine.getPhase()).toBe('pregame');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(engine.getPhase()).toBe('ingame');
  });

  it('prints no lobby or mention stats', async () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Alice has joined (2/16)!');
    sent = [];

    engine.handleLine('[MVP+] Alice: hey MeMain');
    await engine.idle();

    expect(stats.lookups).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('leaves the tab list and the action bar alone', () => {
    sidebar = SIDEBAR_INGAME;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(engine.actionbarSegment()).not.toBeNull();

    engine.handleLine('§eThis is a private game!');

    expect(engine.actionbarSegment()).toBeNull();
    // The names painted before detection are taken back down.
    expect(engine.tabName('Alice')).toBeNull();
    expect(refreshed).toBe(2);
  });

  it('runs no lookups for an automatic /who reply', async () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');

    engine.handleLine('ONLINE: MeMain, Alice, Bob');
    await engine.idle();

    expect(stats.lookups).toEqual([]);
    expect(sent.filter(line => line.includes('Alice'))).toEqual([]);
  });

  it('still answers a /who the player asked for', async () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.requestWho();
    expect(commands).toEqual(['/who']);

    engine.handleLine('ONLINE: MeMain, Alice, Bob');
    await engine.idle();

    expect(stats.lookups).toEqual(['MeMain', 'Alice', 'Bob']);
  });

  it('does nothing when the gating is switched off', () => {
    config.disableInPrivateGames = false;
    sidebar = SIDEBAR_INGAME;

    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    vi.advanceTimersByTime(10_000);

    expect(engine.isPrivateGame()).toBe(true);
    expect(engine.isSuppressed()).toBe(false);
    expect(commands).toEqual(['/who']);
    expect(engine.actionbarSegment()).not.toBeNull();
  });
});

describe('private game state lifecycle', () => {
  it('survives the end of one round in the same private lobby', () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('1st Killer - Alice - 3');

    expect(engine.isPrivateGame()).toBe(true);

    engine.handleLine('Protect your bed and destroy the enemy beds.');
    vi.advanceTimersByTime(10_000);
    expect(commands).toEqual([]);
  });

  it('is dropped once the player is back in the main lobby', () => {
    engine.handleLine('§eThis is a private game!');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('[MVP+] MeMain joined the lobby!');

    expect(engine.isPrivateGame()).toBe(false);

    engine.handleLine('Protect your bed and destroy the enemy beds.');
    vi.advanceTimersByTime(10_000);
    expect(commands).toEqual(['/who']);
  });

  it('is dropped on a reset, but the manual pin is not', () => {
    engine.handleLine('§eThis is a private game!');
    engine.reset();
    expect(engine.isPrivateGame()).toBe(false);

    engine.setPrivateMode('on');
    engine.reset();
    expect(engine.isPrivateGame()).toBe(true);
  });

  it('lets the player pin it either way', () => {
    expect(engine.setPrivateMode('on')).toBe(true);
    expect(engine.isSuppressed()).toBe(true);

    engine.handleLine('§eThis is a private game!');
    expect(engine.setPrivateMode('off')).toBe(false);
    expect(engine.isSuppressed()).toBe(false);

    expect(engine.setPrivateMode('auto')).toBe(true);
  });
});

describe('a game joined while it is running', () => {
  it('sends no /who when it is a private one', () => {
    engine.setPrivateMode('on');
    sidebar = SIDEBAR_INGAME;
    engine.actionbarSegment();
    vi.advanceTimersByTime(10_000);
    expect(engine.getPhase()).toBe('ingame');
    expect(commands).toEqual([]);
  });

  it('is not mistaken for the one that just ended, but is found after it', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: MeMain, Alice');
    await engine.idle();
    sidebar = SIDEBAR_INGAME;
    commands.length = 0;
    engine.handleLine('1st Killer - Alice - 3');
    engine.actionbarSegment();
    vi.advanceTimersByTime(10_000);
    expect([engine.getPhase(), commands]).toEqual(['lobby', []]);

    sidebar = [];
    engine.actionbarSegment();
    sidebar = SIDEBAR_INGAME;
    engine.actionbarSegment();
    vi.advanceTimersByTime(10_000);
    // The last game's roster is gone, so this one gets a /who of its own.
    expect([engine.getPhase(), commands]).toEqual(['ingame', ['/who']]);
  });
});

const START = 'Protect your bed and destroy the enemy beds.';
const RULE = '-'.repeat(53);
const locraw = (mode: string): string => `{"server":"mini1A","gametype":"BEDWARS","mode":"${mode}","map":"Arcade"}`;

describe('a party that was set to private', () => {
  it('stays private through the lobby, for every round', () => {
    engine.handleLine(`${RULE}\n[MVP++] Alice enabled Private Game\n${RULE}`);
    engine.handleLine(START);
    engine.handleLine('1st Killer - Alice - 3');
    engine.handleLine('[MVP+] MeMain joined the lobby!');
    expect(engine.isPrivateGame()).toBe(true);
  });

  it.each([
    '[MVP++] Alice disabled Private Game',
    'You left the party.',
    '[MVP++] Alice has disbanded the party!',
    'The party was disbanded because all invites expired and the party was empty.',
    'You have been kicked from the party by [MVP++] Alice',
    'You are not currently in a party.',
    'The party was transferred to Bob by [MVP++] Alice',
    "You have joined [MVP+] Bob's party!",
  ])('is public again after: %s', (line) => {
    engine.handleLine('[MVP++] Alice enabled Private Game');
    engine.handleLine(line);
    expect(engine.isPrivateGame()).toBe(false);
  });

  it('keeps the running game private when the party breaks up in it', () => {
    engine.handleLine('[MVP++] Alice enabled Private Game');
    engine.handleLine('MeMain has joined (4/4)!');
    engine.handleLine(START);
    engine.handleLine('[MVP++] Alice has disbanded the party!');
    expect(engine.isPrivateGame()).toBe(true);
  });

  it('is not switched by a player typing it', () => {
    engine.handleLine('Alice: Bob enabled Private Game');
    expect(engine.isPrivateGame()).toBe(false);
  });

  it('does not take the notice about an abandoned private game for a new one', () => {
    engine.handleLine("Everyone else in your private game has left and you can't play a game alone.");
    expect(engine.isPrivateGame()).toBe(false);
  });
});

// Someone who joined the party later never saw the announcement.
describe('a private game nobody announced', () => {
  it('is known by a queue size no public mode has', () => {
    engine.handleLine('MeMain has joined (4/4)!');
    expect(engine.isPrivateGame()).toBe(true);
    expect(commands).toEqual([]);
  });

  it.each([[2, 'BEDWARS_EIGHT_TWO', true], [8, 'BEDWARS_FOUR_FOUR', true], [8, 'BEDWARS_EIGHT_ONE', false], [8, 'BEDWARS_TWO_FOUR', false],
    [12, 'BEDWARS_FOUR_THREE', false], [2, 'BEDWARS_TWO_ONE_DUELS_RUSH', false], [8, 'BEDWARS_SOMETHING_NEW', false]])(
    'asks once for the mode when %i players could be either: %s', (max, mode, isPrivate) => {
      engine.handleLine(`Bob has joined (1/${max})!`);
      engine.handleLine(`MeMain has joined (2/${max})!`);
      expect(commands).toEqual(['/locraw']);
      expect(engine.handleLine(locraw(mode))).toBe(true);
      expect(engine.isPrivateGame()).toBe(isPrivate);
      // Only our own answer is hidden, not one the player or a mod asked for.
      expect(engine.handleLine(locraw(mode))).toBe(false);
    });

  it('does not ask for a full-size queue', () => {
    engine.handleLine('MeMain has joined (3/16)!');
    expect(commands).toEqual([]);
    expect(engine.isPrivateGame()).toBe(false);
  });

  it('is noticed at the start when the sidebar came too late, before the /who', () => {
    title = '';
    engine.handleLine('MeMain has joined (4/4)!');
    expect(engine.isPrivateGame()).toBe(false);
    engine.handleLine(START);
    vi.advanceTimersByTime(10_000);
    expect(engine.isPrivateGame()).toBe(true);
    expect(commands).toEqual([]);
  });

  it('is not seen in the odd-sized queue of another game', () => {
    title = '§e§lTNT TAG';
    engine.handleLine('MeMain has joined (4/30)!');
    expect(engine.isPrivateGame()).toBe(false);
  });

  it('ends with the server change, banner or not', async () => {
    const bus = new PacketBus(false);
    engine.subscribe(bus);
    const move = (dimension: number) => bus.dispatch(bus.createEvent('s2c', 'respawn', { dimension }));
    await move(0);
    engine.handleLine('MeMain has joined (4/4)!');
    engine.handleLine(START);
    engine.handleLine('1st Killer - Alice - 3');
    await move(-1);
    expect(engine.isPrivateGame()).toBe(false);
  });
});

describe('a private game named on the scoreboard', () => {
  const ROWS = ['§707/19/26 §8m146🐍§8AC [P]', '§cR §fRed§f: §a✓', '§9B §fBlue§f: §a✓'];

  it('is known after a reconnect into it, before the /who', () => {
    sidebar = ROWS;
    engine.actionbarSegment();
    vi.advanceTimersByTime(10_000);
    expect(engine.isPrivateGame()).toBe(true);
    expect(commands).toEqual([]);
  });

  it('is known when a full party makes it look public, with the action bar off', () => {
    config.bestTeamActionbar = false;
    engine.handleLine('MeMain has joined (16/16)!');
    engine.handleLine(START);
    sidebar = ROWS;
    vi.advanceTimersByTime(10_000);
    expect(engine.isPrivateGame()).toBe(true);
    expect(commands).toEqual([]);
  });

  it('is not seen on the scoreboard of another game', () => {
    title = '§e§lSKYBLOCK';
    sidebar = ['§707/19/26 §8m146AC [P]'];
    engine.actionbarSegment();
    expect(engine.isPrivateGame()).toBe(false);
  });

  it('is not seen in a public game, which has the same line without the [P]', () => {
    sidebar = ['§707/19/26 §8m146🐍§8AC', '§dP §fPink§f: §a✓', '§cR §fRed§f: §a✓'];
    engine.actionbarSegment();
    expect(engine.getPhase()).toBe('ingame');
    expect(engine.isPrivateGame()).toBe(false);
  });
});
