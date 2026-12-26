import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BedwarsEngine } from '../plugins/bedwars/BedwarsEngine';
import { HypixelError } from '../plugins/bedwars/HypixelApi';
import { BedwarsConfig, BedwarsStats, PlayerStats } from '../plugins/bedwars/types';
import { defaultsOf } from './helpers/plugin';
import { TeamState } from '../src/types/state';

function statsFor(username: string, fkdr = 2): BedwarsStats {
  return {
    nicked: false, uuid: username, username,
    stars: 150,
    finalKills: 100, finalDeaths: 50, fkdr,
    wins: 50, losses: 50, wlr: 1,
    bedsBroken: 40, bedsLost: 40, bblr: 1,
    kills: 200, deaths: 200, kdr: 1,
    winstreak: null,
  };
}

function team(name: string, members: string[]): TeamState {
  return {
    name, displayName: name, prefix: '', suffix: '',
    friendlyFire: 0, nameTagVisibility: 'always', color: 0,
    members: new Set(members),
  };
}

class FakeStats {
  lookups: string[] = [];
  failWith: Error | null = null;

  async lookup(username: string): Promise<PlayerStats> {
    this.lookups.push(username);
    if (this.failWith) throw this.failWith;
    return statsFor(username);
  }

  async lookupMany(usernames: string[], onResult?: (name: string, stats: PlayerStats) => void): Promise<Map<string, PlayerStats>> {
    const out = new Map<string, PlayerStats>();
    for (const name of usernames) {
      out.set(name, await this.lookup(name));
      onResult?.(name, out.get(name)!);
    }
    return out;
  }

  clearCache(): void { /* not used here */ }
}

let config: BedwarsConfig;
let stats: FakeStats;
let sent: string[];
let commands: string[];
let teams: Map<string, TeamState>;
let debugLines: string[];
let errorLines: string[];
let engine: BedwarsEngine;

beforeEach(() => {
  config = defaultsOf<BedwarsConfig>('bedwars');
  config.lobbyStats = true;
  stats = new FakeStats();
  sent = [];
  commands = [];
  teams = new Map();
  debugLines = [];
  errorLines = [];

  engine = new BedwarsEngine({
    getConfig: () => config,
    stats: stats as never,
    sendChat: (lines) => sent.push(...lines),
    sendCommand: (command) => commands.push(command),
    getTeams: () => teams,
    getSelfName: () => 'MeMain',
    log: { error: (msg) => errorLines.push(msg), debug: (msg) => debugLines.push(msg) },
  });
  engine.start();
});

describe('phase tracking', () => {
  it('enters pregame on a lobby join line', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    expect(engine.getPhase()).toBe('pregame');
  });

  it('enters ingame on the game start banner and returns to lobby at game end', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(engine.getPhase()).toBe('ingame');
    engine.handleLine('1st Killer - Alice - 3');
    expect(engine.getPhase()).toBe('lobby');
  });

  it('returns to lobby when the player lands in the main lobby without an end banner', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(engine.getPhase()).toBe('ingame');
    engine.handleLine('[MVP+] MeMain joined the lobby!');
    expect(engine.getPhase()).toBe('lobby');
  });

  it('stays ingame when somebody else joins the main lobby', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('[MVP+] Alice joined the lobby!');
    expect(engine.getPhase()).toBe('ingame');
  });

  it('stays ingame when a player types the banner into chat', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('Alice: MeMain joined the lobby!');
    expect(engine.getPhase()).toBe('ingame');
  });

  it('resets to lobby on stop', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.stop();
    expect(engine.getPhase()).toBe('lobby');
  });
});

describe('auto /who', () => {
  it('sends /who when a game starts', async () => {
    config.autoWhoDelayMs = 0;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(commands).toEqual(['/who']);
  });

  it('starts a dream-mode game from the divider-and-title banner', async () => {
    config.autoWhoDelayMs = 0;
    engine.handleLine('▬'.repeat(64));
    engine.handleLine('              Bed Wars Rush');
    expect(engine.getPhase()).toBe('ingame');
    expect(commands).toEqual(['/who']);
  });

  it('waits the configured delay before asking', async () => {
    vi.useFakeTimers();
    config.autoWhoDelayMs = 1000;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(commands).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(commands).toEqual(['/who']);
    vi.useRealTimers();
  });

  it('asks only once per game, however many banner lines arrive', async () => {
    config.autoWhoDelayMs = 0;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(commands).toEqual(['/who']);
  });

  it('drops a pending /who when the game ends first', async () => {
    vi.useFakeTimers();
    config.autoWhoDelayMs = 5000;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('1st Killer - Alice - 3');
    vi.advanceTimersByTime(5000);
    expect(commands).toEqual([]);
    vi.useRealTimers();
  });

  it('stays quiet when autoWho is off', async () => {
    config.autoWho = false;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(commands).toEqual([]);
  });

  it('hides the reply to its own /who', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    const consumed = engine.handleLine('ONLINE: Alice, Bob');
    expect(consumed).toBe(true);
  });

  it('leaves a /who the player typed themselves visible', async () => {
    const consumed = engine.handleLine('ONLINE: Alice, Bob');
    expect(consumed).toBe(false);
  });

  it('only swallows one reply per request', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: Alice, Bob');
    expect(engine.handleLine('ONLINE: Alice, Bob')).toBe(false);
  });
});

describe('tab list', () => {
  const build = (refreshTab: (username?: string) => boolean): BedwarsEngine => new BedwarsEngine({
    getConfig: () => config,
    stats: stats as never,
    sendChat: (lines) => sent.push(...lines),
    sendCommand: (command) => commands.push(command),
    getTeams: () => teams,
    getSelfName: () => 'MeMain',
    log: { error: () => undefined, debug: (msg) => debugLines.push(msg) },
    refreshTab,
  });

  it('shows no names of its own once tab stats are switched off', async () => {
    let refreshed = 0;
    const withTab = build(() => { refreshed++; return true; });
    withTab.start();
    withTab.handleLine('Protect your bed and destroy the enemy beds.');
    await withTab.reportTeams(['Alice']);
    expect(withTab.tabName('Alice')).toContain('Alice');

    refreshed = 0;
    config.tabStats = false;
    withTab.onConfigChanged();
    expect(refreshed).toBe(1);
    expect(withTab.tabName('Alice')).toBeNull();
  });

  it('logs why a tab update was skipped, when debug is on', async () => {
    const asked: Array<string | undefined> = [];
    const withTab = build((username) => { asked.push(username); return false; });
    withTab.start();
    config.debugChat = true;
    config.tabStats = true;

    await withTab.showStats('Alice');
    expect(asked).toEqual([]); // showStats doesn't touch the tab list, only chat/mention/who paths do

    teams.set('Red', team('Red', ['Alice']));
    await withTab.reportTeams(['Alice']);
    expect(asked[0]).toBe('Alice');
    expect(debugLines).toContain('tab: Alice is not in the tab list');
  });
});

describe('debugChat', () => {
  it('stays silent by default', () => {
    engine.handleLine('Alice has joined (2/16)!');
    expect(debugLines).toEqual([]);
  });

  it('logs the raw line and the routing outcome once switched on', () => {
    config.debugChat = true;
    engine.handleLine('Alice has joined (2/16)!');
    expect(debugLines.some(l => l.includes('Alice has joined'))).toBe(true);
    expect(debugLines.some(l => l.includes('phase=pregame'))).toBe(true);
  });

  it('shows the swallowed auto-/who reply as consumed', () => {
    config.debugChat = true;
    config.autoWhoDelayMs = 0;
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: Alice, Bob');
    expect(debugLines.some(l => l.includes('consumed=true'))).toBe(true);
  });

  it('also logs what the module sends back, not just what it receives', async () => {
    config.debugChat = true;
    await engine.showStats('Alice');
    expect(debugLines.some(l => l.startsWith('send:'))).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
  });

  it('stays silent on the outgoing side too when switched off', async () => {
    await engine.showStats('Alice');
    expect(debugLines).toEqual([]);
    expect(sent.length).toBeGreaterThan(0);
  });
});

describe('packet-path safety', () => {
  it('returns without waiting for the API, so it cannot stall the s2c queue', () => {
    // ProxyCore awaits this handler inside one serialised queue: a lookup that
    // never resolves must not hold up the packets behind it.
    stats.lookup = () => new Promise<PlayerStats>(() => undefined);

    engine.handleLine('Alice has joined (2/16)!');
    const before = Date.now();
    const result = engine.handleLine('Alice: hi');

    expect(typeof result).toBe('boolean');
    expect(Date.now() - before).toBeLessThan(50);
  });

  it('swallows a failing lookup rather than rejecting into the pipeline', async () => {
    stats.failWith = new Error('kaboom');
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('Alice: hi');
    await expect(engine.idle()).resolves.toBeUndefined();
  });

  it('logs an unexpected error from detached work instead of discarding it silently', async () => {
    // Not a HypixelError and not from stats.lookup — something further down
    // the reportTeams path throwing, which the old track() dropped with no
    // trace anywhere: no chat message, no log line, nothing.
    teams.set('Red', {
      name: 'Red', displayName: 'Red', prefix: '', suffix: '',
      friendlyFire: 0, nameTagVisibility: 'always', color: 0,
      get members(): Set<string> { throw new Error('scoreboard exploded'); },
    } as never);

    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: Alice, Bob');
    await engine.idle();

    expect(errorLines.some(l => l.includes('scoreboard exploded'))).toBe(true);
  });
});

describe('team reporting', () => {
  it('ranks the scoreboard teams that contain /who players', async () => {
    teams.set('Red', team('Red', ['Alice']));
    teams.set('Blue', team('Blue', ['Bob']));

    await engine.reportTeams(['Alice', 'Bob']);
    const text = sent.join('\n');
    expect(text).toContain('Team threat');
    expect(text).toContain('Alice');
    expect(text).toContain('Bob');
  });

  it('drops the trailing team number from the display label', async () => {
    teams.set('Red2', team('Red2', ['Alice']));

    await engine.reportTeams(['Alice']);
    const text = sent.join('\n');
    expect(text).toContain('Red');
    expect(text).not.toContain('Red2');
  });

  it('merges same-colour numbered sub-teams into one roster', async () => {
    // Hypixel gives BedWars each player their own one-member scoreboard team
    // (Red1, Red2, ...), not one shared team per colour.
    teams.set('Red1', team('Red1', ['Alice']));
    teams.set('Red2', team('Red2', ['Carol']));
    teams.set('Blue1', team('Blue1', ['Bob']));

    await engine.reportTeams(['Alice', 'Carol', 'Bob']);
    const text = sent.join('\n');
    expect(text).toContain('Alice');
    expect(text).toContain('Carol');
    expect(text).toContain('Bob');
    // One "Red" heading, not one per sub-team.
    expect((text.match(/Red/g) ?? []).length).toBe(1);
  });

  it('falls back to a flat roster before the scoreboard teams exist', async () => {
    await engine.reportTeams(['Alice', 'Bob']);
    const text = sent.join('\n');
    expect(text).toContain('Lobby (2)');
    expect(text).toContain('Alice');
  });

  it('does nothing when ranking is disabled', async () => {
    config.teamRanking.enabled = false;
    await engine.reportTeams(['Alice']);
    expect(sent).toEqual([]);
  });

  it('keeps you out of the flat roster when own-team display is off', async () => {
    config.teamRanking.showOwnTeam = false;
    await engine.reportTeams(['Alice', 'MeMain']);
    const text = sent.join('\n');
    expect(text).toContain('Alice');
    expect(text).not.toContain('MeMain');
    expect(text).toContain('Lobby (1)');
  });

  it('still lists you when own-team display is on', async () => {
    config.teamRanking.showOwnTeam = true;
    await engine.reportTeams(['Alice', 'MeMain']);
    expect(sent.join('\n')).toContain('MeMain');
  });
});

describe('lobby and mention stats', () => {
  it('shows stats for someone talking in a pre-game lobby', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('[MVP+] Alice: hi');
    await engine.idle();
    expect(stats.lookups).toEqual(['Alice']);
    expect(sent.join('')).toContain('Alice');
  });

  it('shows each lobby speaker only once', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('Alice: hi');
    engine.handleLine('Alice: again');
    await engine.idle();
    expect(stats.lookups).toEqual(['Alice']);
  });

  it('ignores lobby chatter once the game has started', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('Alice: rush mid');
    await engine.idle();
    expect(stats.lookups).toEqual([]);
  });

  it('still reacts to a mention mid-game', async () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('Alice: nice one MeMain');
    await engine.idle();
    expect(stats.lookups).toEqual(['Alice']);
  });

  it('repeats stats for a repeat mention, unlike lobby chatter', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('Alice: hey MeMain');
    engine.handleLine('Alice: MeMain again');
    await engine.idle();
    expect(stats.lookups).toEqual(['Alice', 'Alice']);
  });

  it('never looks up the player themselves', async () => {
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('MeMain: hello');
    await engine.idle();
    expect(stats.lookups).toEqual([]);
  });

  it('honours the lobbyStats and mentionStats switches', async () => {
    config.lobbyStats = false;
    config.mentionStats = false;
    engine.handleLine('Alice has joined (2/16)!');
    engine.handleLine('Alice: hi MeMain');
    await engine.idle();
    expect(stats.lookups).toEqual([]);
  });
});

describe('error handling', () => {
  it('turns a missing key into one warning, not a stack trace', async () => {
    stats.failWith = new HypixelError('no-key', 'nope');
    await engine.showStats('Alice');
    expect(sent.join('')).toContain('/proxal bw setkey');
  });

  it('does not repeat the same warning within the cooldown', async () => {
    stats.failWith = new HypixelError('bad-key', 'nope');
    await engine.showStats('Alice');
    await engine.showStats('Bob');
    expect(sent).toHaveLength(1);
  });

  it('reports an unexpected error as a network problem instead of throwing', async () => {
    stats.failWith = new Error('kaboom');
    await expect(engine.showStats('Alice')).resolves.toBeUndefined();
    expect(sent.join('')).toContain('Hypixel API');
  });
});

describe('blacklist badges', () => {
  let badges: Map<string, string>;
  let badgedEngine: BedwarsEngine;

  beforeEach(() => {
    badges = new Map();
    badgedEngine = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: (lines) => sent.push(...lines),
      sendCommand: (command) => commands.push(command),
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => undefined, debug: () => undefined },
      badges: (username) => badges.get(username.toLowerCase()) ?? '',
    });
    badgedEngine.start();
  });

  // /proxal bw stats and chat-triggered stats (mention/lobby speaker) always
  // show badges, regardless of phase — the player either asked directly or
  // someone was just talked about, so tags are always worth showing there.
  it('appends the badge run to /proxal bw stats, even outside a game', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    expect(badgedEngine.getPhase()).toBe('lobby');
    await badgedEngine.showStats('Alice');
    expect(sent[0]).toContain('§8[§cS§8]§r');
  });

  it('leaves the line alone when the player has no badges', async () => {
    await badgedEngine.showStats('Alice');
    expect(sent[0]).not.toContain('[§c');
  });

  it('appends the badge run to a lobby/mention stat line, even outside a game', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    badgedEngine.handleLine('Alice has joined (2/16)!');
    expect(badgedEngine.getPhase()).toBe('pregame');
    badgedEngine.handleLine('Alice: hi');
    await badgedEngine.idle();
    expect(sent.join('')).toContain('§8[§cS§8]§r');
  });

  // The /who ranking and flat roster are passive — they only show badges
  // while an actual game is running.
  it('omits badges in the flat-roster fallback while not in a game', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    expect(badgedEngine.getPhase()).toBe('lobby');
    await badgedEngine.reportTeams(['Alice', 'Bob']);
    expect(sent.join('\n')).not.toContain('§8[§cS§8]§r');
  });

  it('shows badges in the flat-roster fallback once a game is running', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    badgedEngine.handleLine('Protect your bed and destroy the enemy beds.');
    expect(badgedEngine.getPhase()).toBe('ingame');
    await badgedEngine.reportTeams(['Alice', 'Bob']);
    expect(sent.join('\n')).toContain('§8[§cS§8]§r');
  });

  it('omits badges per member in a ranked team while not in a game', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    teams.set('Red', team('Red', ['Alice']));
    teams.set('Blue', team('Blue', ['Bob']));
    await badgedEngine.reportTeams(['Alice', 'Bob']);
    expect(sent.join('\n')).not.toContain('§8[§cS§8]§r');
  });

  it('shows badges per member in a ranked team once a game is running', async () => {
    badges.set('alice', '§8[§cS§8]§r');
    teams.set('Red', team('Red', ['Alice']));
    teams.set('Blue', team('Blue', ['Bob']));
    badgedEngine.handleLine('Protect your bed and destroy the enemy beds.');
    await badgedEngine.reportTeams(['Alice', 'Bob']);
    expect(sent.join('\n')).toContain('§8[§cS§8]§r');
  });
});

describe('badge prefetch', () => {
  // badges() only reads a cache, so without waiting for the lookup the ranking
  // prints untagged and the tags turn up later, detached from the line they
  // belong to. This is that wait.
  it('holds the ranking until the badges for the same /who are in', async () => {
    const badges = new Map<string, string>();
    let release = (): void => undefined;
    const prefetched: string[][] = [];

    const engineWithPrefetch = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: (lines) => sent.push(...lines),
      sendCommand: (command) => commands.push(command),
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => undefined, debug: () => undefined },
      badges: (username) => badges.get(username.toLowerCase()) ?? '',
      prefetchBadges: (usernames) => {
        prefetched.push(usernames);
        return new Promise<void>((resolve) => {
          release = () => { badges.set('alice', '§8[§cS§8]§r'); resolve(); };
        });
      },
    });
    engineWithPrefetch.start();
    engineWithPrefetch.handleLine('Protect your bed and destroy the enemy beds.');

    const ranking = engineWithPrefetch.reportTeams(['Alice', 'Bob']);
    await Promise.resolve();
    expect(sent).toEqual([]);

    release();
    await ranking;

    expect(prefetched).toEqual([['Alice', 'Bob']]);
    expect(sent.join('\n')).toContain('§8[§cS§8]§r');
  });

  it('still prints the ranking when the badge lookup fails', async () => {
    const engineWithPrefetch = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: (lines) => sent.push(...lines),
      sendCommand: (command) => commands.push(command),
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => undefined, debug: () => undefined },
      prefetchBadges: () => Promise.resolve(),
    });
    engineWithPrefetch.start();
    await engineWithPrefetch.reportTeams(['Alice', 'Bob']);
    expect(sent.join('\n')).toContain('Alice');
  });
});

describe('painting the tab list again', () => {
  let changes: string[];
  let watched: BedwarsEngine;

  beforeEach(() => {
    changes = [];
    watched = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: (lines) => sent.push(...lines),
      sendCommand: (command) => commands.push(command),
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => undefined, debug: () => undefined },
      refreshTab: () => { changes.push(watched.getPhase()); return true; },
    });
    watched.start();
  });

  it('happens once with every phase move, after it', () => {
    watched.handleLine('Alice has joined (2/16)!');
    watched.handleLine('Bob has joined (3/16)!');
    watched.handleLine('Protect your bed and destroy the enemy beds.');
    watched.handleLine('                                  1st Killer - Alice');

    expect(changes).toEqual(['pregame', 'ingame', 'lobby']);
  });

  it('happens for a game joined in progress, taken from the sidebar', () => {
    const sidebar: BedwarsEngine = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: (lines) => sent.push(...lines),
      sendCommand: (command) => commands.push(command),
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => undefined, debug: () => undefined },
      getSidebarLines: () => ['§aR §fRed: §a✔', '§9B §fBlue: §a✔'],
      refreshTab: () => { changes.push(sidebar.getPhase()); return true; },
    });
    sidebar.start();
    sidebar.actionbarSegment();

    expect(changes).toEqual(['ingame']);
  });
});
