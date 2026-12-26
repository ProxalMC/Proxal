import { describe, it, expect, beforeEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { GameStateTracker } from '../src/core/GameStateTracker';
import { BedwarsEngine } from '../plugins/bedwars/BedwarsEngine';
import { parseSidebarTeams } from '../plugins/bedwars/Sidebar';
import { BedwarsConfig, BedwarsStats, PlayerStats } from '../plugins/bedwars/types';
import { defaultsOf } from './helpers/plugin';
import { TeamState } from '../src/types/state';

describe('parseSidebarTeams', () => {
  it('reads bed, survivor count and elimination rows', () => {
    const teams = parseSidebarTeams([
      '§eBed Wars',
      '§7 15/08/26',
      '',
      '§cR §fRed: §a✔',
      '§9B §fBlue: §a2',
      '§aG §fGreen: §c✗',
      '§eY §fYellow: §a✔ §7(You)',
      '',
      '§fEvents: §aDiamond II',
    ]);

    expect(teams.map(t => t.name)).toEqual(['Red', 'Blue', 'Green', 'Yellow']);
    expect(teams[3].isSelf).toBe(true);
  });

  /** Verbatim from logs/proxal.log — Hypixel salts every row with a stray emoji. */
  it('reads the rows Hypixel actually sends, emoji salt and all', () => {
    const teams = parseSidebarTeams([
      '§708/16/26  §8m7🍫§81CM',
      ' 💣',
      'Time Left: §a09:👽§a59',
      '  🔮',
      '§cR §fRed§f: §a🐍§a§l✓§7 YOU',
      '§9B §fBlue§f: §a👾§a§l✓',
      '   🌠',
      'Kills: §a0🍭',
      '    ⚽',
      'Mode: §aBed Ru🏀§ash Duel',
      'Overall Winstr👹eak: §a0',
      'Mode Winstreak🎁: §a0',
      '     🎉',
      '§ewww.hypixel.ne🎂§et',
    ]);

    expect(teams.map(t => t.name)).toEqual(['Red', 'Blue']);
    expect(teams[0]).toMatchObject({ color: '§c', letter: 'R', bed: true, alive: true, isSelf: true });
    expect(teams[1]).toMatchObject({ color: '§9', letter: 'B', bed: true, alive: true, isSelf: false });
  });

  it('keeps rows apart that only look like teams', () => {
    // "Time Left: 09:59" ends in digits after a colon, like a survivor count.
    expect(parseSidebarTeams(['Time Left: §a09:👽§a59', 'Kills: §a0🍭'])).toEqual([]);
  });

  it('reads survivor counts and eliminations with the emoji salt', () => {
    const teams = parseSidebarTeams(['§cR §fRed§f: §a🐍§a2', '§9B §fBlue§f: §c👾§c§l✗']);
    expect(teams[0]).toMatchObject({ bed: false, alive: true, playersAlive: 2 });
    expect(teams[1]).toMatchObject({ bed: false, alive: false });
  });

  it('treats a zero survivor count as dead', () => {
    const [team] = parseSidebarTeams(['§9B §fBlue: §a0']);
    expect(team.alive).toBe(false);
  });

  it('ignores rows that are not team rows', () => {
    expect(parseSidebarTeams(['§fMap: §aLighthouse', '§fPlayers: §a16', ''])).toEqual([]);
  });
});

describe('GameStateTracker sidebar', () => {
  let bus: PacketBus;
  let tracker: GameStateTracker;

  async function dispatch(name: string, data: Record<string, unknown>) {
    await bus.dispatch(bus.createEvent('s2c', name, data));
  }

  beforeEach(() => {
    bus = new PacketBus(false);
    tracker = new GameStateTracker();
    tracker.subscribe(bus);
  });

  it('renders sidebar entries through their team prefix and suffix, best score first', async () => {
    await dispatch('scoreboard_objective', { name: 'bw', action: 0, displayText: '§eBed Wars', type: 'integer' });
    await dispatch('scoreboard_display_objective', { position: 1, name: 'bw' });
    await dispatch('scoreboard_team', {
      team: 'line_a', mode: 0, name: 'line_a', prefix: '§cR §fRed: ', suffix: '§a✔',
      friendlyFire: 0, nameTagVisibility: 'always', color: 15, players: ['§1§r'],
    });
    await dispatch('scoreboard_score', { itemName: '§1§r', action: 0, scoreName: 'bw', value: 5 });
    await dispatch('scoreboard_score', { itemName: '§2§r', action: 0, scoreName: 'bw', value: 9 });

    // The stub entry name sits between prefix and suffix, exactly as the
    // vanilla client draws it — it strips out again as a colour code.
    expect(tracker.getSidebarLines()).toEqual(['§2§r', '§cR §fRed: §1§r§a✔']);
  });

  it('drops removed entries and forgets the objective when it is deleted', async () => {
    await dispatch('scoreboard_display_objective', { position: 1, name: 'bw' });
    await dispatch('scoreboard_score', { itemName: 'a', action: 0, scoreName: 'bw', value: 1 });
    await dispatch('scoreboard_score', { itemName: 'b', action: 0, scoreName: 'bw', value: 2 });
    await dispatch('scoreboard_score', { itemName: 'b', action: 1, scoreName: 'bw' });
    expect(tracker.getSidebarLines()).toEqual(['a']);

    await dispatch('scoreboard_objective', { name: 'bw', action: 1 });
    expect(tracker.getSidebarLines()).toEqual([]);
    expect(tracker.state.sidebarObjective).toBe('');
  });

  it('ignores objectives shown anywhere but the sidebar', async () => {
    await dispatch('scoreboard_display_objective', { position: 0, name: 'health' });
    await dispatch('scoreboard_score', { itemName: 'a', action: 0, scoreName: 'health', value: 1 });
    expect(tracker.getSidebarLines()).toEqual([]);
  });
});

function statsFor(username: string, fkdr: number): BedwarsStats {
  return {
    nicked: false, uuid: username, username,
    stars: 100,
    finalKills: 100, finalDeaths: 50, fkdr,
    wins: 50, losses: 50, wlr: 1,
    bedsBroken: 40, bedsLost: 40, bblr: 1,
    kills: 200, deaths: 200, kdr: 1,
    winstreak: null,
  };
}

function team(name: string, prefix: string, members: string[]): TeamState {
  return {
    name, displayName: name, prefix, suffix: '',
    friendlyFire: 0, nameTagVisibility: 'always', color: 15,
    members: new Set(members),
  };
}

describe('best team action bar', () => {
  let config: BedwarsConfig;
  let teams: Map<string, TeamState>;
  let sidebar: string[];
  let engine: BedwarsEngine;
  /** Blacklist tags per lowercased name, as the blacklist engine would supply them. */
  let badges: Record<string, string>;
  /** FKDR per player, which is all the default weights need to rank them. */
  const fkdr: Record<string, number> = {
    RedOne: 8, RedTwo: 6, BlueOne: 3, BlueTwo: 2, GreenOne: 1, MeMain: 1,
  };

  const createStats = () => ({
    async lookup(username: string): Promise<PlayerStats> {
      return statsFor(username, fkdr[username] ?? 1);
    },
    async lookupMany(usernames: string[], onResult: (name: string, stats: PlayerStats) => void): Promise<Map<string, PlayerStats>> {
      for (const n of usernames) onResult(n, statsFor(n, fkdr[n] ?? 1));
      return new Map(usernames.map(n => [n, statsFor(n, fkdr[n] ?? 1)]));
    },
    clearCache(): void { /* unused */ },
  });
  let stats: ReturnType<typeof createStats>;

  /** Runs a game start plus the /who reply, so the engine holds real rosters. */
  async function startGame(): Promise<void> {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: MeMain, RedOne, RedTwo, BlueOne, BlueTwo, GreenOne');
    await engine.idle();
  }

  beforeEach(() => {
    config = defaultsOf<BedwarsConfig>('bedwars');
    stats = createStats();
    sidebar = [];
    badges = {};
    teams = new Map([
      ['Red', team('Red', '§c', ['RedOne', 'RedTwo'])],
      ['Blue', team('Blue', '§9', ['BlueOne', 'BlueTwo'])],
      ['Green', team('Green', '§a', ['GreenOne'])],
      ['Yellow', team('Yellow', '§e', ['MeMain'])],
    ]);

    engine = new BedwarsEngine({
      getConfig: () => config,
      stats: stats as never,
      sendChat: () => { /* ignored here */ },
      sendCommand: () => { /* ignored here */ },
      getTeams: () => teams,
      getSelfName: () => 'MeMain',
      log: { error: () => { /* ignored */ }, debug: () => { /* ignored */ } },
      getSidebarLines: () => sidebar,
      badges: (username) => badges[username.toLowerCase()] ?? '',
    });
    engine.start();
  });

  it('names the strongest alive team while it still has its bed', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔', '§eY §fYellow: §a✔ §7(You)'];

    expect(engine.bestTeamLine()).toBe('§cRed');
  });

  it('promotes the next team once the best one is eliminated', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §c✗', '§9B §fBlue: §a✔', '§aG §fGreen: §a✔'];

    expect(engine.bestTeamLine()).toBe('§9Blue');
  });

  it('lists the survivors once a team has lost its bed', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §a2', '§9B §fBlue: §a✔'];
    // Two of them share the bar, so each is cut down to stars, name and FKDR.
    expect(engine.bestTeamLine()).toBe('§f[100✫] §cRedOne §c8.00 §8• §f[100✫] §cRedTwo §c6.00');

    engine.handleLine('RedOne was killed by MeMain. FINAL KILL!');
    sidebar = ['§cR §fRed: §a1', '§9B §fBlue: §a✔'];
    expect(engine.bestTeamLine()).toContain('§cRedTwo');
    expect(engine.bestTeamLine()).not.toContain('RedOne');
  });

  it('gives a lone survivor the full stat line and their blacklist tags', async () => {
    badges['redone'] = '§8[§cCHEATER§8]';
    await startGame();
    sidebar = ['§cR §fRed: §a1'];

    // Strongest first, so the one still standing is the one worth naming.
    expect(engine.bestTeamLine())
      .toBe('§f[100✫] §8| §cRedOne §8| §7FKDR §c8.00 §8| §7WLR §f1.00 §8| §7BB §f40 §8[§cCHEATER§8]');
  });

  it('drops a team the elimination banner called out, even if the sidebar lags', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔'];
    expect(engine.bestTeamLine()).toBe('§cRed');

    engine.handleLine('TEAM ELIMINATED > Red Team has been eliminated!');
    expect(engine.bestTeamLine()).toBe('§9Blue');
  });

  it('always names the player in solo modes, bed or no bed', async () => {
    teams = new Map([
      ['Red', team('Red', '§c', ['RedOne'])],
      ['Blue', team('Blue', '§9', ['BlueOne'])],
    ]);
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    engine.handleLine('ONLINE: MeMain, RedOne, BlueOne');
    await engine.idle();
    sidebar = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔'];

    expect(engine.bestTeamLine()).toContain('§cRedOne');
  });

  it('skips the player\'s own team even without the (You) marker', async () => {
    await startGame();
    sidebar = ['§eY §fYellow: §a✔', '§aG §fGreen: §a✔'];

    expect(engine.bestTeamLine()).toContain('§aGreenOne');
    expect(engine.bestTeamLine()).not.toContain('MeMain');
  });

  it('falls back to the sidebar name and colour without stats', () => {
    engine.handleLine('Protect your bed and destroy the enemy beds.');
    sidebar = ['§cR §fRed: §a✔'];

    expect(engine.bestTeamLine()).toBe('§cRed');
  });

  it('hands the hub a segment, but only ingame and only when enabled', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §a✔'];

    expect(engine.actionbarSegment()).toBe('§cRed');

    config.bestTeamActionbar = false;
    expect(engine.actionbarSegment()).toBeNull();

    config.bestTeamActionbar = true;
    engine.handleLine('1st Killer - Alice - 3');
    expect(engine.actionbarSegment()).toBeNull();
  });

  describe('the same teams for the dashboard', () => {
    it('lists every enemy still in the game, the one of the action bar first', async () => {
      badges['redone'] = '§cS';
      await startGame();
      sidebar = ['§aG §fGreen: §a✔', '§9B §fBlue: §a✔', '§cR §fRed: §a✔', '§eY §fYellow: §a✔'];

      const game = engine.game()!;
      expect(game.map(t => t.name)).toEqual(['Red', 'Blue', 'Green']);
      expect(engine.bestTeamLine()).toBe(game[0]!.color + game[0]!.name);
      expect(game[0]!.players).toEqual([
        { name: 'RedOne', nicked: false, stars: '§f100✫', fkdr: '§c8.00', wlr: '1.00', threat: expect.stringMatching(/^§.\d+$/), badges: '§cS' },
        expect.objectContaining({ name: 'RedTwo', badges: '' }),
      ]);
      expect(game[0]!.threat).toBeGreaterThan(game[1]!.threat!);
      expect(game[0]!.threatColor).toMatch(/^§.$/);
    });

    it('drops beaten teams, dead players and the own team of a nicked player', async () => {
      teams.set('Yellow', team('Yellow', '§e', ['SomeNick']));
      await startGame();
      sidebar = ['§cR §fRed: §a1', '§9B §fBlue: §c✗', '§aG §fGreen: §a✔', '§eY §fYellow: §a✔ §7(You)'];
      engine.handleLine('RedOne was killed by MeMain. FINAL KILL!');
      engine.handleLine('TEAM ELIMINATED > Green Team has been eliminated!');

      expect(engine.game()!.map(t => [t.name, t.players.map(p => p.name)])).toEqual([['Red', ['RedTwo']]]);
    });

    it('lists a player without stats, and gives no threat to a team nobody is known of', async () => {
      stats.lookupMany = async (_names, onResult) => {
        const found = new Map<string, PlayerStats>([
          ['RedOne', statsFor('RedOne', 8)],
          ['GreenOne', { nicked: true, username: 'GreenOne' }],
        ]);
        found.forEach((value, name) => onResult(name, value));
        return found;
      };
      await startGame();
      sidebar = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔', '§aG §fGreen: §a✔'];

      const byName = new Map(engine.game()!.map(t => [t.name, t]));
      expect(byName.get('Red')!.players.find(p => p.name === 'RedTwo'))
        .toEqual({ name: 'RedTwo', nicked: false, stars: null, fkdr: null, wlr: null, threat: null, badges: '' });
      expect(byName.get('Blue')!.threat).toBeNull();
      expect(byName.get('Green')).toMatchObject({ threat: 50, players: [{ nicked: true, stars: null, threat: '§c50' }] });
    });

    it('is there without the action bar, but only in a game that is not private', async () => {
      config.bestTeamActionbar = false;
      sidebar = ['§cR §fRed: §a✔'];
      expect(engine.game()).toBeNull();
      await startGame();
      expect(engine.game()).toHaveLength(1);

      engine.setPrivateMode('on');
      expect(engine.game()).toBeNull();
      engine.setPrivateMode('off');
      engine.handleLine('1st Killer - Alice - 3');
      expect(engine.game()).toBeNull();
    });
  });

  it('has nothing to paint once it is stopped', async () => {
    await startGame();
    sidebar = ['§cR §fRed: §a✔'];

    engine.stop();
    expect(engine.actionbarSegment()).toBeNull();
  });

  it('goes ingame from the sidebar alone, for a game joined after the banner', () => {
    // No start banner at all — exactly what a reconnect or a proxy restart looks like.
    expect(engine.getPhase()).toBe('lobby');
    sidebar = ['§cR §fRed: §a✔', '§9B §fBlue: §a✔'];

    expect(engine.actionbarSegment()).toBe('§cRed');
    expect(engine.getPhase()).toBe('ingame');
  });

  it('stays in the lobby on a sidebar without team rows', () => {
    sidebar = ['§fMap: §aLighthouse', '§fPlayers: §a16'];
    expect(engine.actionbarSegment()).toBeNull();
    expect(engine.getPhase()).toBe('lobby');
  });
});
