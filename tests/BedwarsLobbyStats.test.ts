import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BedwarsEngine } from '../plugins/bedwars/BedwarsEngine';
import { TabNames } from '../src/core/TabNames';
import { PacketBus } from '../src/core/PacketBus';
import { BedwarsConfig, BedwarsStats, PlayerStats } from '../plugins/bedwars/types';
import type { BlacklistConfig } from '../plugins/blacklist/types';
import type { TabListEntry, TeamState } from '../src/types/state';
import { defaultsOf } from './helpers/plugin';

const START = 'Protect your bed and destroy the enemy beds.';
const ROWS = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔'];

function statsFor(username: string): BedwarsStats {
  return {
    nicked: false, uuid: username, username, stars: 150,
    finalKills: 100, finalDeaths: 50, fkdr: 2, wins: 50, losses: 50, wlr: 1,
    bedsBroken: 40, bedsLost: 40, bblr: 1, kills: 200, deaths: 200, kdr: 1, winstreak: null,
  };
}

/** Every lookup stays open until the test answers it. */
class SlowStats {
  asked: string[] = [];
  cache = new Map<string, PlayerStats>();
  private open = new Map<string, () => void>();

  lookup(username: string): Promise<PlayerStats> {
    this.asked.push(username);
    return new Promise((resolve) => {
      this.open.set(username, () => { this.cache.set(username, statsFor(username)); resolve(statsFor(username)); });
    });
  }

  async lookupMany(names: string[], onResult?: (name: string, stats: PlayerStats) => void): Promise<Map<string, PlayerStats>> {
    const out = new Map<string, PlayerStats>();
    await Promise.all(names.map(async (name) => {
      const stats = await this.lookup(name);
      out.set(name, stats);
      onResult?.(name, stats);
    }));
    return out;
  }

  peek(username: string): PlayerStats | undefined { return this.cache.get(username); }

  async answer(username: string): Promise<void> {
    this.open.get(username)!();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

let config: BedwarsConfig;
let stats: SlowStats;
let sent: string[];
let commands: string[];
let sidebar: string[];
let title: string | undefined;
let colour: string;
let shown: Map<string, string | null>;
let bus: PacketBus;
let engine: BedwarsEngine;

const packet = (name: string, data: Record<string, unknown>): Promise<unknown> =>
  bus.dispatch(bus.createEvent('s2c', name, data));

beforeEach(async () => {
  config = defaultsOf<BedwarsConfig>('bedwars');
  config.lobbyStats = true;
  config.autoWhoDelayMs = 0;
  stats = new SlowStats();
  sent = [];
  commands = [];
  sidebar = [];
  title = undefined;
  colour = '';
  shown = new Map();
  bus = new PacketBus(false);
  const tab = new TabNames({
    bus,
    sendToClient: (_name, data) => {
      for (const row of data['data'] as Array<{ uuid: string; displayName: string | null }>) shown.set(row.uuid, row.displayName);
    },
    tabList: () => new Map(['Alice', 'Bob'].map(name => [name, { uuid: name, name, displayName: null } as TabListEntry])),
  });
  tab.add({
    owner: 'bedwars', priority: 0,
    render: (username) => {
      const name = engine.tabName(username);
      return name === null ? null : { name };
    },
  });
  engine = new BedwarsEngine({
    getConfig: () => config,
    stats: stats as never,
    sendChat: lines => sent.push(...lines),
    sendCommand: command => commands.push(command),
    getTeams: () => new Map(colour ? [['t', { name: 't', prefix: colour, members: new Set(['Alice']) } as TeamState]] : []),
    getSelfName: () => 'MeMain',
    log: { error: () => undefined, debug: () => undefined },
    refreshTab: username => tab.refresh(username),
    getSidebarLines: () => sidebar,
    getSidebarTitle: () => title,
  });
  engine.subscribe(bus);
  engine.start();
  await packet('login', { dimension: 0 });
});

describe('leaving without a banner', () => {
  it('stops looking up chatters once a queue was left for the main lobby', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    await packet('respawn', { dimension: -1 });
    await packet('respawn', { dimension: 0 });
    engine.handleLine('Alice: hi');
    expect(engine.getPhase()).toBe('lobby');
    expect(stats.asked).toEqual([]);
  });

  it('keeps the game through a respawn in the same world', async () => {
    engine.handleLine(START);
    await packet('respawn', { dimension: 0 });
    expect(engine.getPhase()).toBe('ingame');
  });

  it('adopts a running game joined straight after another one', async () => {
    engine.handleLine(START);
    await packet('respawn', { dimension: -1 });
    sidebar = ROWS;
    engine.actionbarSegment();
    expect(engine.getPhase()).toBe('ingame');
  });

  it('is not fooled by rows the old game left on the sidebar', async () => {
    engine.handleLine(START);
    sidebar = ROWS;
    await packet('respawn', { dimension: -1 });
    engine.actionbarSegment();
    expect(engine.getPhase()).toBe('lobby');
  });

  it('drops a ranking and a lobby line that arrive after leaving', async () => {
    engine.handleLine('Bob has joined (2/16)!');
    engine.handleLine('Bob: hi');
    engine.handleLine(START);
    engine.handleLine('ONLINE: Alice');
    await packet('respawn', { dimension: -1 });
    await stats.answer('Alice');
    await stats.answer('Bob');
    await engine.idle();
    expect(sent).toEqual([]);
    expect(shown.size).toBe(0);
  });
});

it('by default only looks up lobby players who say your name', () => {
  config.lobbyStats = defaultsOf<BedwarsConfig>('bedwars').lobbyStats;
  expect(defaultsOf<BlacklistConfig>('blacklist').lobbyChat).toBe(false);
  engine.handleLine('Alice has joined (2/16)!');
  engine.handleLine('Alice: hi');
  engine.handleLine('Bob: hi MeMain');
  expect(stats.asked).toEqual(['Bob']);
});

describe('queues of other games', () => {
  it.each([['§e§lSKYWARS', []], ['§e§lBED WARS', ['Alice']], [undefined, ['Alice']]])('title %s', (shownTitle, asked) => {
    title = shownTitle;
    engine.handleLine('Alice has joined (2/12)!');
    engine.handleLine('Alice: hi');
    expect(stats.asked).toEqual(asked);
  });
});

describe('tab stats', () => {
  it('picks up a team colour that arrived after the stats', async () => {
    engine.handleLine(START);
    await packet('player_info', { action: 'add_player', data: [{ uuid: 'Alice', name: 'Alice', displayName: null }] });
    engine.handleLine('ONLINE: Alice, Bob');
    await stats.answer('Alice');
    colour = '§c';
    await stats.answer('Bob');
    await engine.idle();
    expect(shown.get('Alice')).toContain('§cAlice');
  });

  it('shows each player as soon as their own lookup is in', async () => {
    engine.handleLine(START);
    engine.handleLine('ONLINE: Alice, Bob');
    await stats.answer('Alice');
    expect(shown.get('Alice')).toContain('Alice');
    expect(shown.has('Bob')).toBe(false);
    expect(sent).toEqual([]);
    await stats.answer('Bob');
    await engine.idle();
    expect(sent.join('\n')).toContain('Bob');
  });

  it('keeps them for the whole game, even once the cache has let go', async () => {
    engine.handleLine(START);
    engine.handleLine('ONLINE: Alice');
    await stats.answer('Alice');
    stats.cache.clear();
    const row = { uuid: 'Alice', name: 'Alice', displayName: null };
    await packet('player_info', { action: 'add_player', data: [row] });
    expect(row.displayName).toContain('FKDR');
  });

  it('are taken down in the lobby, cached or not', async () => {
    engine.handleLine(START);
    engine.handleLine('ONLINE: Alice');
    await stats.answer('Alice');
    engine.handleLine('1st Killer - Alice - 3');
    expect(shown.get('Alice')).toBeNull();
    const row = { uuid: 'Alice', name: 'Alice', displayName: null };
    await packet('player_info', { action: 'add_player', data: [row] });
    expect(row.displayName).toBeNull();
  });
});

describe('players whose lookup failed', () => {
  async function failOnce(): Promise<string[][]> {
    const asked: string[][] = [];
    stats.lookupMany = async (names, onResult) => {
      asked.push(names);
      const known = asked.length === 1 ? names.filter(n => n !== 'Bob') : names;
      for (const name of known) onResult?.(name, statsFor(name));
      return new Map(known.map(name => [name, statsFor(name)]));
    };
    engine.handleLine(START);
    engine.handleLine('ONLINE: Alice, Bob');
    await engine.idle();
    return asked;
  }

  it('are asked about once more and then land on the tab', async () => {
    vi.useFakeTimers();
    try {
      const asked = await failOnce();
      expect(shown.has('Bob')).toBe(false);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(asked).toEqual([['Alice', 'Bob'], ['Bob']]);
      expect(shown.get('Bob')).toContain('Bob');
    } finally { vi.useRealTimers(); }
  });

  it('are left alone once the game is over', async () => {
    vi.useFakeTimers();
    try {
      const asked = await failOnce();
      engine.handleLine('1st Killer - Alice - 3');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(asked).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});
