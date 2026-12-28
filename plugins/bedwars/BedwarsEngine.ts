import type { IconLookup } from '../../src/sdk';
import type { Packets } from '../_lib/packets';
import type { TeamState } from '../../src/types/state';
import { BedwarsConfig, GamePlayer, GameTeam, PlayerStats } from './types';
import { MojangError } from '../../src/sdk';
import { HypixelError } from './HypixelApi';
import type { GameRecorder } from './GameHistory';
import { StatsService } from './StatsService';
import { fkdrColor, formatDetailed, formatStar, formatStatLine, nickBadge, starColor } from './StatsFormatter';
import { formatRanking, playerThreat, rankTeams, threatColor } from './TeamRanking';
import { findTeamColor, teamColorCode } from '../_lib/teams';
import { SidebarTeam, parseSidebarTeams, sanitize } from './Sidebar';
import { isPlayerAuthored, messageAnnouncesPrivateGame, parseLocraw, partyPrivacy, privateBySize } from './PrivateGame';
import { parseGameJoin } from '../_lib/PartyParser';
import {
  extractText, isGameEnd, isGameStart, mentionsName, stripColor,
  parseFinalKill, parseLobbyChat, parseLobbyJoin, parseMainLobbyJoin,
  parseTeamEliminated, parseWhoList,
} from '../_lib/ChatParser';

export type GamePhase = 'lobby' | 'pregame' | 'ingame';

/**
 * How the private-game state is decided: from chat and the queue ('auto'), or
 * pinned by hand with `/proxal bw private on|off` for a server whose wording the
 * detector does not know.
 */
export type PrivateMode = 'auto' | 'on' | 'off';

/** One warning per problem per minute; the alternative is a wall of red text. */
const WARN_COOLDOWN_MS = 60_000;

/** Hypixel counts requests per five minutes, but most failures pass sooner. */
const RETRY_MS = 60_000;

/** "07/19/26 m146AC [P]", as sanitize() leaves it: without slashes and brackets. */
const PRIVATE_SERVER_LINE = /^\d{6} +\w+ +P$/;

const WARNINGS: Record<string, string> = {
  'no-key': '§cNo Hypixel API key set. Use §e/proxal bw setkey <key>§c.',
  'bad-key': '§cHypixel rejected your API key. Set a new one with §e/proxal bw setkey <key>§c.',
  'rate-limited': '§cHypixel rate limit hit — stats paused briefly.',
  'network': '§cCould not reach the Hypixel API.',
};

export interface BedwarsDeps {
  getConfig(): BedwarsConfig;
  stats: StatsService;
  /** Sends lines to the local client, one chat packet per line. */
  sendChat(lines: string[]): void;
  /** Sends a command upstream as if the player typed it. */
  sendCommand(command: string): void;
  getTeams(): Map<string, TeamState>;
  getSelfName(): string;
  log: { error(message: string): void; debug(message: string): void };
  /** Asks for the names in the tab list again. False when it has no such player. */
  refreshTab?(username?: string): boolean;
  /** Optional: the sidebar as rendered, top line first. Without it the action bar stays off. */
  getSidebarLines?(): string[];
  /** Optional: the sidebar's title, which names the game being played. */
  getSidebarTitle?(): string | undefined;
  /** Optional: blacklist badge run for a username, or '' when they carry no tags. */
  badges?(username: string): string;
  /** Optional: pack glyphs in place of text labels. */
  icon?: IconLookup;
  /**
   * Optional: resolves once blacklist tags for these players are cached.
   * `badges()` only ever reads a cache, so without waiting here the ranking is
   * a race against the blacklist lookup started by the same /who — and it is a
   * race the ranking usually wins, printing untagged and leaving the tags to
   * turn up later out of context.
   */
  prefetchBadges?(usernames: string[]): Promise<void>;
  /** Optional: writes the games down. */
  recorder?: GameRecorder;
}

export class BedwarsEngine {
  private deps: BedwarsDeps;
  private running = false;
  private phase: GamePhase = 'lobby';
  /** Set while an auto-/who is outstanding, so its reply is consumed rather than shown. */
  private awaitingWho = false;
  private shownThisLobby: Set<string> = new Set();
  private lastWarnAt: Map<string, number> = new Map();
  private pending: Promise<void> = Promise.resolve();
  /** The previous chat message: the game-start banner needs the line above the title. */
  private previousLine = '';
  private whoTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last /who: scoreboard team label → its colour and roster. */
  private roster: Map<string, { color: string; usernames: string[] }> = new Map();
  /** Last /who: stats for everyone the API knew, keyed by the name /who printed. */
  private rosterStats: Map<string, PlayerStats> = new Map();
  /** Lowercased names taken out by a final kill this game. */
  private finalKilled: Set<string> = new Set();
  /** Lowercased team names the elimination banner has called out this game. */
  private eliminatedTeams: Set<string> = new Set();
  /** Last sidebar dump written to the debug log, so it is only written on change. */
  private lastSidebarDump = '';
  /** True once this game has been recognised as a private one. */
  private privateGame = false;
  /** True while the party is set to private, which outlasts any single game. */
  private privateParty = false;
  /** Seats in the current queue, and the mode from /locraw, once known. */
  private queueSize: number | null = null;
  private mode: string | null = null;
  /** Whether /locraw was sent in this queue, and whether its reply is still due. */
  private askedMode = false;
  private awaitingMode = false;
  /** Manual override for that; 'auto' leaves it to the detector. */
  private privateMode: PrivateMode = 'auto';
  /** Set while the sidebar may still show the game that just ended. */
  private sidebarStale = false;
  /** Set while the outstanding /who was typed rather than fired automatically. */
  private manualWho = false;
  /** Hypixel moves the player between servers by changing this. */
  private dimension: number | null = null;
  /** Counts games left, so a lookup can tell that its game is over. */
  private generation = 0;

  constructor(deps: BedwarsDeps) {
    this.deps = deps;
  }

  subscribe(packets: Packets): void {
    packets.on('s2c', 'chat', (event) => {
      if (!this.running) return;

      const data = event.data as { message?: string; position?: number };
      if (typeof data.message !== 'string') return;
      // Position 2 is the action bar — never chat worth parsing.
      if (data.position === 2) return;

      // Must stay synchronous: awaiting an API call here stalls every packet
      // behind this one. Routing decides synchronously; lookups run detached.
      if (this.handleLine(extractText(data.message))) event.cancel();
    });

    // The "joined the lobby!" banner is not printed for every rank, so the
    // world change is the only exit that every player goes through.
    for (const name of ['login', 'respawn']) {
      packets.on('s2c', name, (event) => {
        const { dimension } = event.data as { dimension: number };
        const sameWorld = name === 'respawn' && dimension === this.dimension;
        this.dimension = dimension;
        if (sameWorld) return;
        // First, while it is still known what kind of game this was.
        this.finishRecord(false);
        this.forgetQueue();
        if (this.phase === 'lobby') return;
        this.endGame();
        // Without old rows on it, the next team rows belong to a running game.
        this.sidebarStale = parseSidebarTeams(this.deps.getSidebarLines?.() ?? []).length >= 2;
      });
    }
  }

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
    this.reset();
  }

  reset(): void {
    this.finishRecord(false);
    // Direct, not setPhase: the client is about to get a new tab list.
    this.phase = 'lobby';
    this.generation++;
    this.awaitingWho = false;
    this.previousLine = '';
    this.cancelWho();
    this.shownThisLobby.clear();
    this.roster.clear();
    this.rosterStats.clear();
    this.finalKilled.clear();
    this.eliminatedTeams.clear();
    this.manualWho = false;
    this.sidebarStale = false;
    // A different server means a different game; the manual override is a
    // user setting and deliberately survives.
    this.forgetQueue();
    this.privateParty = false;
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  /**
   * True while queued for BedWars. Every Hypixel minigame prints the same join
   * line, so the sidebar has the last word; without a title the line counts.
   */
  isQueued(): boolean {
    if (this.phase !== 'pregame') return false;
    const title = stripColor(this.deps.getSidebarTitle?.() ?? '').trim();
    return title === '' || /bed ?wars/i.test(title);
  }

  /** True while the current game is taken to be a private one. */
  isPrivateGame(): boolean {
    if (this.privateMode !== 'auto') return this.privateMode === 'on';
    return this.privateGame || this.privateParty;
  }

  /**
   * True while passive output must stay off. Everything automatic asks this:
   * the auto-/who, the printed ranking, tab overrides, the action bar and the
   * chat-triggered stat lines. Explicit commands bypass it on purpose.
   */
  isSuppressed(): boolean {
    return this.deps.getConfig().disableInPrivateGames && this.isPrivateGame();
  }

  /** `/proxal bw private <on|off|auto>`. Returns the state it settled on. */
  setPrivateMode(mode: PrivateMode): boolean {
    this.privateMode = mode;
    // Going quiet mid-game has to take the names in the tab list down with it.
    this.deps.refreshTab?.();
    return this.isPrivateGame();
  }

  getPrivateMode(): PrivateMode {
    return this.privateMode;
  }

  /**
   * Called when this game, or the whole party, turned out to be private. A
   * game is over with the server change; a party announces itself only once and
   * then plays round after round.
   */
  private markPrivate(what: 'game' | 'party'): void {
    const known = this.privateGame || this.privateParty;
    if (what === 'game') this.privateGame = true;
    else this.privateParty = true;
    if (known) return;
    this.deps.log.debug('private game detected — features suppressed');
    if (!this.deps.getConfig().disableInPrivateGames) return;
    this.cancelWho();
    this.awaitingWho = false;
    this.deps.refreshTab?.();
    this.emit(['§8[§cProxal§8] §7Private game — BedWars features are off. §8(/proxal bw private off)']);
  }

  /** What was learned about the current server's game, which the next one does not share. */
  private forgetQueue(): void {
    this.deps.recorder?.forgetQueue();
    this.privateGame = false;
    this.queueSize = null;
    this.mode = null;
    this.askedMode = false;
    this.awaitingMode = false;
  }

  /** The scoreboard marks a private game, which also covers one joined halfway through. */
  private checkScoreboard(): void {
    if (this.privateGame) return;
    const title = stripColor(this.deps.getSidebarTitle?.() ?? '');
    if (this.phase !== 'ingame' && !/bed ?wars/i.test(title)) return;
    const lines = this.deps.getSidebarLines?.() ?? [];
    if (lines.some(line => PRIVATE_SERVER_LINE.test(sanitize(line)))) this.markPrivate('game');
  }

  /** Compares the queue's size with what its mode seats in public. */
  private checkQueueSize(): void {
    // Also in a private party, which can break up while the game goes on.
    if (this.queueSize === null || this.privateGame) return;
    // Other games have sizes of their own, so this has to be BedWars for certain.
    const title = stripColor(this.deps.getSidebarTitle?.() ?? '');
    if (this.phase !== 'ingame' && this.mode === null && !/bed ?wars/i.test(title)) return;

    const verdict = privateBySize(this.queueSize, this.mode);
    if (verdict === true) this.markPrivate('game');
    if (verdict !== 'ask' || this.askedMode || this.privateParty) return;
    if (this.privateMode !== 'auto' || !this.deps.getConfig().disableInPrivateGames) return;
    this.askedMode = true;
    this.awaitingMode = true;
    this.deps.sendCommand('/locraw');
  }

  /**
   * The one place the phase moves. Anything rendered under a phase rule — tab
   * badges, chat tags — is stale the moment it changes, so the tab list is
   * painted again instead of waiting for the next packet that happens to redraw it.
   */
  private setPhase(phase: GamePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.deps.refreshTab?.();
  }

  /**
   * Drops back to the lobby phase and forgets what only made sense inside the
   * game. Not a full reset(): the client keeps its tab list across a Hypixel
   * lobby switch, so the entries are repainted by the phase change rather
   * than abandoned.
   */
  private endGame(finished = false): void {
    this.finishRecord(finished);
    this.generation++;
    this.setPhase('lobby');
    this.awaitingWho = false;
    this.manualWho = false;
    this.cancelWho();
    this.roster.clear();
    this.rosterStats.clear();
    this.sidebarStale = true;
    this.finalKilled.clear();
    this.eliminatedTeams.clear();
  }

  /** Does nothing when the game is written down already. */
  private finishRecord(finished: boolean): void {
    this.deps.recorder?.finish(finished, !this.isPrivateGame());
  }

  /** Every outgoing chat line goes through here so debugChat can see it too. */
  private emit(lines: string[]): void {
    if (this.deps.getConfig().debugChat) {
      for (const line of lines) this.deps.log.debug(`send: ${JSON.stringify(line)}`);
    }
    this.deps.sendChat(lines);
  }

  /**
   * Routes one plain-text chat line. Synchronous by design — see subscribe().
   * Returns true when the line was an auto-/who reply and should be hidden.
   */
  handleLine(line: string): boolean {
    const debug = this.deps.getConfig().debugChat;
    // Unconditional on the raw line, before any parsing can reject it — this
    // is the one place that shows what Hypixel actually sent when a feature
    // that should have fired stayed silent.
    if (debug) this.deps.log.debug(`chat: ${JSON.stringify(line)}`);
    const consumed = this.routeLine(line);
    if (debug) this.deps.log.debug(`phase=${this.phase} consumed=${consumed}`);
    return consumed;
  }

  private routeLine(line: string): boolean {
    const config = this.deps.getConfig();
    const previous = this.previousLine;
    this.previousLine = line;
    // Anybody can type what a banner says.
    const typed = isPlayerAuthored(line);
    if (!typed) this.deps.recorder?.line(line);

    // Before any of the routing below, because the banner that announces a
    // private game arrives in the same window as the start banner — and the
    // auto-/who fired off that start banner is the first thing that must not
    // happen in one.
    const party = partyPrivacy(line);
    if (party === true) this.markPrivate('party');
    else if (party === false) this.privateParty = false;
    else if (messageAnnouncesPrivateGame(line, config.privateGameMarkers)) this.markPrivate('game');

    const locraw = parseLocraw(line);
    if (locraw) {
      const consumed = this.awaitingMode;
      this.awaitingMode = false;
      this.mode = locraw.mode;
      this.deps.recorder?.locraw(locraw.mode, locraw.map);
      this.checkQueueSize();
      return consumed;
    }

    if (parseLobbyJoin(line)) {
      if (this.phase !== 'pregame') this.shownThisLobby.clear();
      this.setPhase('pregame');
      this.queueSize = parseGameJoin(line)?.max ?? null;
      this.checkQueueSize();
      return false;
    }

    // The banner spans several lines, so only the first one may trigger.
    if (!typed && this.phase !== 'ingame' && isGameStart(line, previous)) {
      this.deps.recorder?.begin(false);
      this.setPhase('ingame');
      this.shownThisLobby.clear();
      this.finalKilled.clear();
      this.eliminatedTeams.clear();
      // Before the /who, in case the sidebar was too late to tell in the queue.
      this.checkQueueSize();
      if (config.autoWho && !this.isSuppressed()) this.scheduleWho(config.autoWhoDelayMs);
      return false;
    }

    if (!typed && isGameEnd(line)) {
      this.endGame(true);
      return false;
    }

    // A game left early — eliminated and /lobby'd out, or simply abandoned —
    // never prints an end banner, so this is the only thing that says the game
    // is behind us. Without it the phase would stay 'ingame' for the whole
    // time spent in the main lobby, and every badge drawn under a phase rule
    // would keep rendering there.
    const lobbyJoin = parseMainLobbyJoin(line);
    if (lobbyJoin && lobbyJoin.toLowerCase() === this.deps.getSelfName().toLowerCase()) {
      this.endGame();
      this.forgetQueue();
      return false;
    }

    // Sidebar rows only count the survivors of a team; who exactly is left has
    // to come from the kill feed.
    const victim = parseFinalKill(line);
    if (victim) {
      this.finalKilled.add(victim.toLowerCase());
      return false;
    }

    // Belt and braces next to the sidebar's ✗: the banner is unambiguous, and
    // it lands the moment the team goes out.
    const eliminated = parseTeamEliminated(line);
    if (eliminated) {
      this.eliminatedTeams.add(eliminated.toLowerCase());
      return false;
    }

    const names = parseWhoList(line);
    if (names) {
      const consumed = this.awaitingWho;
      // A /who the player typed themselves is answered even in a private game.
      const manual = this.manualWho;
      this.awaitingWho = false;
      this.manualWho = false;
      this.track(this.reportTeams(names, manual));
      return consumed;
    }

    if (this.isSuppressed()) return false;

    const chat = parseLobbyChat(line);
    if (chat) this.track(this.handleChatMessage(chat.sender, chat.message, config));
    return false;
  }

  /** Called after a settings change, which may take the stats off the tab list or change how they read. */
  onConfigChanged(): void {
    this.deps.refreshTab?.();
  }

  /** What stands in place of a name in the tab list, or null to leave it alone. */
  tabName(username: string): string | null {
    const config = this.deps.getConfig();
    const stats = config.tabStats && !this.isSuppressed() ? this.tabStats(username) : undefined;
    if (!stats) return null;
    return formatStatLine(stats, config.display, findTeamColor(username, this.deps.getTeams()) || undefined, this.deps.icon);
  }

  /**
   * What the tab list may show for a player: nothing outside a game, and in one
   * the /who result, which has to outlive the cache's TTL.
   */
  tabStats(username: string): PlayerStats | undefined {
    if (this.phase !== 'ingame') return undefined;
    return this.rosterStats.get(username) ?? this.deps.stats.peek(username);
  }

  /** Pushes freshly known stats into the tab list, if that is switched on. */
  private updateTab(usernames: string[], config: BedwarsConfig): void {
    if (!config.tabStats || !this.deps.refreshTab) return;
    for (const username of usernames) {
      const found = this.deps.refreshTab(username);
      if (config.debugChat) this.deps.log.debug(`tab: ${username} ${found ? 'updated' : 'is not in the tab list'}`);
    }
  }

  /**
   * Queues detached work so a failure cannot reject into the packet pipeline.
   * The error is logged, not swallowed — an unlogged rejection here used to
   * mean a lookup or a ranking could fail completely silently.
   */
  private track(work: Promise<void>): void {
    this.pending = this.pending.then(() => work).catch((err: unknown) => {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      this.deps.log.error(`unhandled error: ${message}`);
    });
  }

  /** Resolves once every lookup started so far has settled. */
  async idle(): Promise<void> {
    await this.pending;
  }

  private async handleChatMessage(sender: string, message: string, config: BedwarsConfig): Promise<void> {
    const self = this.deps.getSelfName();
    if (sender.toLowerCase() === self.toLowerCase()) return;

    const isMention = config.mentionStats && mentionsName(message, self);
    const isLobbySpeaker = config.lobbyStats && this.isQueued();
    if (!isMention && !isLobbySpeaker) return;

    // A mention is always worth showing; repeat lobby chatter is not.
    if (!isMention) {
      if (this.shownThisLobby.has(sender.toLowerCase())) return;
      this.shownThisLobby.add(sender.toLowerCase());
    }

    const stats = await this.safeLookup(sender);
    if (!stats) return;
    // Lobby chatter is of no interest once that lobby is behind us.
    if (!isMention && this.phase !== 'pregame') return;
    this.emit([this.withBadges(formatStatLine(stats, config.display, undefined, this.deps.icon), sender)]);
    this.updateTab([sender], config);
  }

  /**
   * Appends a blacklist badge run, if any, after a chat line. Always shown —
   * this backs the two places tags are worth showing regardless of phase:
   * someone was just talked about (chat message) or explicitly asked about
   * (/proxal bw stats).
   */
  private withBadges(line: string, username: string): string {
    const badges = this.deps.badges?.(username);
    return badges ? `${line} ${badges}` : line;
  }

  /**
   * Same as withBadges, but only outside of a chat-triggered or explicit
   * lookup — the passive /who ranking and flat roster only show tags while
   * an actual game is running, not while still queued in a lobby.
   */
  private withBadgesIngame(line: string, username: string): string {
    return this.phase === 'ingame' ? this.withBadges(line, username) : line;
  }

  /** Looks up every name from a /who and prints the team ranking. */
  async reportTeams(usernames: string[], force = false): Promise<void> {
    const config = this.deps.getConfig();
    // Nothing passive in a private game — not even the lookups, which would
    // otherwise spend the API budget on a roster nobody asked about.
    if (!force && this.isSuppressed()) return;
    // The action bar ranks the same rosters, so the lookups still have to run
    // when only it is switched on; the printed ranking is skipped further down.
    if (!config.teamRanking.enabled && !config.bestTeamActionbar) return;

    const self = this.deps.getSelfName();
    const generation = this.generation;
    this.roster = this.collectTeams(usernames);
    const show = (username: string, result: PlayerStats): void => {
      if (generation !== this.generation) return;
      this.rosterStats.set(username, result);
      this.updateTab([username], config);
    };
    let statsByName: Map<string, PlayerStats>;
    try {
      // Both lookups for the same roster run together, and the output waits for
      // both, so the ranking is printed once — with the tags already in it. The
      // tab list and the action bar take each player as they come in.
      const [stats] = await Promise.all([
        this.deps.stats.lookupMany(usernames, show),
        this.deps.prefetchBadges?.(usernames) ?? Promise.resolve(),
      ]);
      statsByName = stats;
    } catch (err) {
      this.warn(err);
      return;
    }
    // Each failure has been reported by reportError() with its real reason.
    if (generation !== this.generation) return;
    const missing = usernames.filter(name => !statsByName.has(name));
    if (missing.length > 0) {
      setTimeout(() => {
        if (generation === this.generation) this.track(this.deps.stats.lookupMany(missing, show).then(() => undefined));
      }, RETRY_MS).unref?.();
    }
    if (statsByName.size === 0) return;

    // Again, because the team colours arrive while the lookups run.
    const teams = this.collectTeams(usernames);
    // Colours and tags that arrived after a player's own entry was painted.
    if (config.tabStats && !this.isSuppressed()) this.deps.refreshTab?.();
    // Kept even when the ranking itself is switched off below, because the
    // action bar is ranked from the same data.
    this.roster = teams;

    if (!config.teamRanking.enabled) return;

    if (teams.size === 0) {
      this.emit(this.formatFlatList(usernames, statsByName, config));
      return;
    }

    const ranked = rankTeams({
      teams,
      statsByName,
      weights: config.teamRanking.weights,
      selfName: self,
      ownTeams: this.ownTeamLabels(),
      showOwnTeam: config.teamRanking.showOwnTeam,
      maxTeams: config.teamRanking.maxTeams,
      // The ranking is a passive /who result, not a chat trigger or an
      // explicit lookup, so it follows the ingame-only rule.
      badgesFor: (username) => (this.phase === 'ingame' ? this.deps.badges?.(username) ?? '' : ''),
    });
    this.emit(formatRanking(ranked, this.deps.icon));
  }

  /**
   * The action bar segment, or null when there is nothing to show. Called once
   * a second by the action bar hub, which owns the packet — reading the sidebar
   * on that beat is also what keeps the phase in step with a game joined late.
   */
  actionbarSegment(): string | null {
    if (!this.running) return null;
    const config = this.deps.getConfig();
    if (!this.deps.getSidebarLines) return null;

    // These two matter to the tab and the /who as well, with or without the bar.
    const raw = this.deps.getSidebarLines();
    const teams = parseSidebarTeams(raw);
    this.adoptSidebarPhase(teams);
    this.checkScoreboard();
    this.deps.recorder?.beat(this.phase === 'pregame');
    if (!config.bestTeamActionbar) return null;

    if (config.debugChat) {
      // Only on change: a per-second dump of an unchanged sidebar would bury
      // everything else in the log.
      const dump = JSON.stringify(raw);
      if (dump !== this.lastSidebarDump) {
        this.lastSidebarDump = dump;
        this.deps.log.debug(`actionbar rows (${teams.length} parsed): ${dump}`);
      }
    }

    // After adoptSidebarPhase, so a private game joined late still tracks its
    // phase — only the painting stops.
    if (this.isSuppressed()) return null;

    if (this.phase !== 'ingame') return null;
    const line = this.bestTeamLine(teams);
    if (config.debugChat) {
      this.deps.log.debug(`actionbar: sidebar=${raw.length} teams=${teams.length} line=${line ?? 'none'}`);
    }
    return line;
  }

  /**
   * A game the player dropped into — a reconnect, or a proxy restart — never
   * shows the start banner, and used to leave the engine stuck in 'lobby' for
   * the whole match. Team rows on the sidebar only exist once a game runs, so
   * they are taken as proof of one.
   */
  private adoptSidebarPhase(teams: SidebarTeam[]): void {
    // The rows of a finished game stay up on its end screen, and are no proof of
    // a new one until they have been gone once.
    if (teams.length < 2) this.sidebarStale = false;
    if (this.phase === 'ingame' || teams.length < 2 || this.sidebarStale) return;

    // From the queue it is the start, only seen before its banner.
    this.deps.recorder?.begin(this.phase !== 'pregame');
    this.setPhase('ingame');
    this.finalKilled.clear();
    this.eliminatedTeams.clear();
    this.deps.log.debug('joined a running game — phase taken from the sidebar');
    // Nothing is known about anybody yet, so the roster has to be fetched.
    if (this.roster.size === 0 && this.deps.getConfig().autoWho && !this.isSuppressed()) {
      this.scheduleWho(this.deps.getConfig().autoWhoDelayMs);
    }
  }

  /**
   * `/proxal bw sidebar` — every input the action bar is built from, so a blank
   * bar can be traced to the step that produced nothing.
   */
  describeActionbar(): string[] {
    const config = this.deps.getConfig();
    const out = [
      '§8§m      §r §cAction bar §8§m      §r',
      `§7phase §f${this.phase} §8| §7enabled §f${config.bestTeamActionbar}`
      + ` §8| §7hooks §f${this.deps.getSidebarLines ? 'sidebar' : 'no-sidebar'}`,
      `§7private §f${this.isPrivateGame()} §8(${this.privateMode})`
      + ` §8| §7suppressed §f${this.isSuppressed()}`,
    ];

    const raw = this.deps.getSidebarLines?.() ?? [];
    out.push(`§7Sidebar lines: §f${raw.length}`);
    for (const line of raw) out.push(`  §8${JSON.stringify(line)}`);

    const teams = parseSidebarTeams(raw);
    out.push(`§7Parsed teams: §f${teams.length}`);
    for (const team of teams) {
      out.push(`  ${team.color || '§f'}${team.name}`
        + ` §8bed=${team.bed} alive=${team.alive} left=${team.playersAlive ?? '-'} you=${team.isSelf}`);
    }

    out.push(`§7Rosters from /who: §f${[...this.roster.keys()].join(', ') || '§8none'}`);
    if (this.finalKilled.size > 0) out.push(`§7Final-killed: §f${[...this.finalKilled].join(', ')}`);
    if (this.eliminatedTeams.size > 0) out.push(`§7Eliminated: §f${[...this.eliminatedTeams].join(', ')}`);
    out.push(`§7Best line: ${this.bestTeamLine() ?? '§8none'}`);
    return out;
  }

  /**
   * The strongest enemy team still in the game, as it should read on the
   * action bar, or null while there is nothing to show. Recomputed from the
   * sidebar every tick, so a team dropping out promotes the next one by
   * itself. Exposed for tests.
   */
  bestTeamLine(parsed?: SidebarTeam[]): string | null {
    const best = this.enemies(parsed)[0];
    if (!best) return null;

    const { team, color, alive, isSolo } = best;
    // The team name only carries information while the team is a group
    // behind a bed. A solo player, or the survivors of a broken bed, are
    // named individually — that is who is actually still out there.
    return alive.length > 0 && (!team.bed || isSolo)
      ? alive.map(name => this.describePlayer(name, color, alive.length === 1)).join(' §8• ')
      : `${color}${team.name}`;
  }

  /**
   * Every enemy team still in the game for the dashboard, strongest first, or
   * null while there is no game to show.
   */
  game(): GameTeam[] | null {
    if (!this.running) return null;
    if (this.phase !== 'ingame' || this.isSuppressed()) return null;

    return this.enemies().map(({ team, color, alive, threat }) => ({
      name: team.name,
      color,
      threat: alive.some(name => this.rosterStats.has(name)) ? Math.round(threat) : null,
      threatColor: threatColor(threat),
      players: alive.map(name => this.gamePlayer(name)),
    }));
  }

  private gamePlayer(name: string): GamePlayer {
    const stats = this.rosterStats.get(name);
    const known = stats && !stats.nicked ? stats : null;
    const threat = this.threatOf(name, this.deps.getConfig().teamRanking.weights);
    return {
      name,
      nicked: stats?.nicked ?? false,
      stars: known && `${starColor(known.stars)}${known.stars}✫`,
      fkdr: known && `${fkdrColor(known.fkdr)}${known.fkdr.toFixed(2)}`,
      wlr: known && known.wlr.toFixed(2),
      threat: stats ? `${threatColor(threat)}${Math.round(threat)}` : null,
      badges: this.deps.badges?.(name) ?? '',
    };
  }

  /** The enemy teams still in the game and who is left on them, strongest first. */
  private enemies(parsed?: SidebarTeam[]) {
    const teams = parsed ?? parseSidebarTeams(this.deps.getSidebarLines?.() ?? []);
    const self = this.deps.getSelfName().toLowerCase();

    return teams.flatMap((team) => {
      if (!team.alive || team.isSelf) return [];
      if (this.eliminatedTeams.has(team.name.toLowerCase())) return [];

      const roster = this.rosterFor(team);
      if (roster?.usernames.some(u => u.toLowerCase() === self)) return [];

      const alive = this.aliveMembers(team, roster?.usernames ?? []);
      return [{
        team,
        color: roster?.color || team.color || '§f',
        alive,
        isSolo: roster?.usernames.length === 1,
        threat: this.teamThreat(alive),
      }];
    }).sort((a, b) => b.threat - a.threat);
  }

  /**
   * One player as they read on the action bar: the name in their team colour,
   * their stats, and any blacklist tags. A lone survivor gets the full
   * configured stat line; with several of them on screen only a star badge and
   * FKDR fit, so that is all the others carry.
   */
  private describePlayer(username: string, color: string, alone: boolean): string {
    const stats = this.rosterStats.get(username);
    const badges = this.deps.badges?.(username) ?? '';
    const tail = badges ? ` ${badges}` : '';

    if (!stats) return `${color}${username}${tail}`;
    if (stats.nicked) return `${nickBadge(this.deps.icon)} ${color}${username}${tail}`;
    if (alone) return `${formatStatLine(stats, this.deps.getConfig().display, color, this.deps.icon)}${tail}`;
    return `${formatStar(stats.stars)} ${color}${username} ${fkdrColor(stats.fkdr)}${stats.fkdr.toFixed(2)}${tail}`;
  }

  /** Roster labels of the team(s) the sidebar flags as yours — works while nicked. */
  private ownTeamLabels(): Set<string> {
    const labels = new Set<string>();
    const sidebar = parseSidebarTeams(this.deps.getSidebarLines?.() ?? []);
    for (const team of sidebar) {
      if (!team.isSelf) continue;
      labels.add(team.name.toLowerCase());
      for (const [label, entry] of this.roster) {
        if (team.color && entry.color === team.color) labels.add(label.toLowerCase());
      }
    }
    return labels;
  }

  /** The /who roster behind a sidebar row, matched by name and then by colour. */
  private rosterFor(team: SidebarTeam): { color: string; usernames: string[] } | undefined {
    const wanted = team.name.toLowerCase();
    for (const [label, entry] of this.roster) {
      if (label.toLowerCase() === wanted) return entry;
    }
    if (!team.color) return undefined;
    for (const entry of this.roster.values()) {
      if (entry.color === team.color) return entry;
    }
    return undefined;
  }

  /**
   * Who is left on a team, strongest first. The sidebar's own survivor count
   * wins over the kill feed: a missed kill line would otherwise leave a dead
   * player on the board for the rest of the game.
   */
  private aliveMembers(team: SidebarTeam, usernames: string[]): string[] {
    const weights = this.deps.getConfig().teamRanking.weights;
    const alive = usernames
      .filter(name => !this.finalKilled.has(name.toLowerCase()))
      .sort((a, b) => this.threatOf(b, weights) - this.threatOf(a, weights));

    const left = team.playersAlive;
    return left !== null && left < alive.length ? alive.slice(0, left) : alive;
  }

  /** Mean threat of the players given. An all-unknown team scores 50, as a nick does. */
  private teamThreat(usernames: string[]): number {
    const weights = this.deps.getConfig().teamRanking.weights;
    const known = usernames.filter(name => this.rosterStats.has(name));
    if (known.length === 0) return 50;
    return known.reduce((sum, name) => sum + this.threatOf(name, weights), 0) / known.length;
  }

  private threatOf(username: string, weights: BedwarsConfig['teamRanking']['weights']): number {
    const stats = this.rosterStats.get(username);
    return stats ? playerThreat(stats, weights) : 50;
  }

  /**
   * Scoreboard team label → its colour and the /who players on it. Hypixel
   * gives BedWars each player their own one-member team (Red1, Red2, ...), so
   * same-label teams are merged into a single roster here rather than one
   * entry overwriting the last.
   */
  private collectTeams(usernames: string[]): Map<string, { color: string; usernames: string[] }> {
    const wanted = new Map(usernames.map(n => [n.toLowerCase(), n]));
    const out = new Map<string, { color: string; usernames: string[] }>();

    for (const [teamName, team] of this.deps.getTeams()) {
      const members: string[] = [];
      for (const member of team.members) {
        const original = wanted.get(member.toLowerCase());
        if (original) members.push(original);
      }
      if (members.length === 0) continue;

      const label = this.teamLabel(teamName, team);
      const existing = out.get(label);
      if (existing) {
        existing.usernames.push(...members);
        if (!existing.color) existing.color = teamColorCode(team);
      } else {
        out.set(label, { color: teamColorCode(team), usernames: members });
      }
    }
    return out;
  }

  /**
   * Hypixel names BedWars teams things like "§cRed2" — a colour plus a digit
   * to tell same-colour teams apart in larger modes. The digit is dropped for
   * display; the ranking already lists members underneath, so it adds noise
   * without adding information.
   */
  private teamLabel(teamName: string, team: TeamState): string {
    const label = (team.displayName || teamName).replace(/§./g, '').trim();
    const withoutNumber = label.replace(/\s*\d+$/, '').trim();
    if (withoutNumber.length > 0) return withoutNumber;
    return label.length > 0 ? label : teamName;
  }

  /** Used before scoreboard teams exist — a flat, threat-sorted roster. */
  private formatFlatList(
    usernames: string[],
    statsByName: Map<string, PlayerStats>,
    config: BedwarsConfig,
  ): string[] {
    const self = this.deps.getSelfName().toLowerCase();
    const rows = usernames
      // With own-team display off there are no teams here to drop, so the
      // player has to be filtered out by name instead.
      .filter(name => config.teamRanking.showOwnTeam || name.toLowerCase() !== self)
      .map(name => statsByName.get(name))
      .filter((s): s is PlayerStats => s !== undefined)
      .sort((a, b) => playerThreat(b, config.teamRanking.weights) - playerThreat(a, config.teamRanking.weights));

    return [
      `§8§m      §r §cLobby (${rows.length}) §8§m      §r`,
      ...rows.map(stats => this.withBadgesIngame(formatStatLine(stats, config.display, undefined, this.deps.icon), stats.username)),
    ];
  }

  /** `/proxal bw stats <player>` — the detailed breakdown. */
  async showStats(username: string): Promise<void> {
    const stats = await this.safeLookup(username);
    if (!stats) return;
    const [header, ...rest] = formatDetailed(stats, this.deps.icon);
    this.emit([this.withBadges(header, username), ...rest]);
  }

  /** `/proxal bw who` — asks the server and lets the normal reply path rank it. */
  requestWho(): void {
    this.awaitingWho = true;
    this.manualWho = true;
    this.deps.sendCommand('/who');
  }

  /**
   * Hypixel needs a moment after the banner before /who answers, and the
   * scoreboard teams the ranking groups by arrive in the same window.
   */
  private scheduleWho(delayMs: number): void {
    this.cancelWho();
    this.awaitingWho = true;
    if (delayMs <= 0) {
      this.deps.sendCommand('/who');
      return;
    }
    this.whoTimer = setTimeout(() => {
      this.whoTimer = null;
      this.checkScoreboard();
      if (this.running && !this.isSuppressed()) this.deps.sendCommand('/who');
    }, delayMs);
  }

  private cancelWho(): void {
    if (this.whoTimer === null) return;
    clearTimeout(this.whoTimer);
    this.whoTimer = null;
  }

  private async safeLookup(username: string): Promise<PlayerStats | null> {
    try {
      return await this.deps.stats.lookup(username);
    } catch (err) {
      this.warn(err);
      return null;
    }
  }

  /** Entry point for failures inside a batch lookup, which only drops the player. */
  reportError(err: unknown): void {
    this.warn(err);
  }

  private warn(err: unknown): void {
    if (err instanceof HypixelError || err instanceof MojangError) {
      this.warnOnce(err.kind, WARNINGS[err.kind] ?? WARNINGS['network']);
      return;
    }
    this.deps.log.error(`${(err as Error).message}`);
    this.warnOnce('network', WARNINGS['network']);
  }

  private warnOnce(kind: string, message: string): void {
    const last = this.lastWarnAt.get(kind) ?? 0;
    if (Date.now() - last < WARN_COOLDOWN_MS) return;
    this.lastWarnAt.set(kind, Date.now());
    this.emit([message]);
  }
}
