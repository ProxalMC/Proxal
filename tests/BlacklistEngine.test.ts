import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BlacklistEngine } from '../plugins/blacklist/BlacklistEngine';
import { BlacklistError } from '../plugins/blacklist/Http';
import { ChatComponent } from '../src/core/MenuUi';
import { BlacklistConfig, BlacklistEntry, BlacklistTag } from '../plugins/blacklist/types';
import { defaultsOf } from './helpers/plugin';

/** Stands in for a resource-pack glyph; only the `S` badge is mapped. */
const GLYPH = '豈';

function tag(overrides: Partial<BlacklistTag> = {}): BlacklistTag {
  return {
    source: 'urchin',
    display: 'Sniper',
    icon: 'S',
    color: 'c',
    priority: 1,
    reason: 'sniped me',
    addedBy: 'Hexze',
    addedAt: null,
    expiresAt: null,
    listType: null,
    ...overrides,
  };
}

class FakeService {
  tagged: Map<string, BlacklistTag[]> = new Map();
  lookups: string[][] = [];
  failWith: Error | null = null;
  keys = true;

  hasAnyKey(): boolean {
    return this.keys;
  }

  async lookupMany(usernames: string[]): Promise<Map<string, BlacklistEntry>> {
    this.lookups.push(usernames);
    if (this.failWith) throw this.failWith;
    const out = new Map<string, BlacklistEntry>();
    for (const username of usernames) {
      out.set(username, { username, uuid: null, tags: this.tagged.get(username) ?? [] });
    }
    return out;
  }

  async lookup(username: string): Promise<BlacklistEntry> {
    return (await this.lookupMany([username])).get(username)!;
  }

  peek(username: string): BlacklistEntry | undefined {
    const tags = this.tagged.get(username);
    return tags ? { username, uuid: null, tags } : undefined;
  }

  clearCache(): void { /* not used here */ }
}

let config: BlacklistConfig;
let service: FakeService;
let chat: string[];
let components: ChatComponent[][];
let commands: string[];
let sounds: string[];
let refreshed: Array<string | undefined>;
let settle: (() => Promise<void>) | undefined;
let pregame: boolean;
let engine: BlacklistEngine;

let logged: string[] = [];
function build(): BlacklistEngine {
  return new BlacklistEngine({
    getConfig: () => config,
    service: service as never,
    sendChat: (lines) => chat.push(...lines),
    sendComponents: (parts) => components.push(parts),
    sendCommand: (command) => commands.push(command),
    playSound: (name) => sounds.push(name),
    getSelfName: () => 'MeMain',
    log: { error: (message) => logged.push(message) },
    refreshTab: (username) => { refreshed.push(username); },
    settleOutput: settle ? () => settle!() : undefined,
    glyphFor: (icon: string) => (icon === 'S' ? GLYPH : null),
    isWaitingLobby: () => pregame,
  });
}

beforeEach(() => {
  config = defaultsOf<BlacklistConfig>('blacklist');
  config.lobbyChat = true;
  config.alerts.delayMs = 0;
  service = new FakeService();
  chat = [];
  components = [];
  commands = [];
  sounds = [];
  refreshed = [];
  settle = undefined;
  pregame = true;
  engine = build();
  engine.start();
});

describe('handleLine', () => {
  it('alerts once per tagged player from a /who list', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater, Innocent');
    await engine.idle();

    expect(service.lookups).toEqual([['Cheater', 'Innocent']]);
    expect(components).toHaveLength(1);
    const text = components[0].map(part => part.text).join('');
    expect(text).toContain('Cheater');
    expect(text).toContain(`§c${GLYPH}`);
    expect(sounds).toEqual(['note.pling']);
  });

  it('does not alert for the same player twice', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(components).toHaveLength(1);
  });

  it('alerts again after a reset, since the lobby has changed', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();
    engine.reset();
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(components).toHaveLength(2);
  });

  it('checks a pre-game lobby speaker', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('[MVP+] Cheater: ez');
    await engine.idle();

    expect(service.lookups).toEqual([['Cheater']]);
    expect(components).toHaveLength(1);
  });

  it('ignores lobby chat when that is switched off', async () => {
    config.lobbyChat = false;
    engine.handleLine('[MVP+] Cheater: ez');
    await engine.idle();

    expect(service.lookups).toEqual([]);
  });

  it('ignores lobby chatter outside the waiting lobby, even with lobbyChat on', async () => {
    pregame = false;
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('[MVP+] Cheater: ez');
    await engine.idle();

    expect(service.lookups).toEqual([]);
  });

  it('checks whoever mentions the player, anywhere, even outside the waiting lobby', async () => {
    pregame = false;
    config.lobbyChat = false;
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('[MVP+] Cheater: watch out for MeMain');
    await engine.idle();

    expect(service.lookups).toEqual([['Cheater']]);
  });

  it('never checks the player themselves', async () => {
    engine.handleLine('MeMain: hello');
    await engine.idle();

    expect(service.lookups).toEqual([]);
  });

  it('stays quiet with alerts off or no key set', async () => {
    config.alerts.enabled = false;
    engine.handleLine('ONLINE: Cheater');
    config.alerts.enabled = true;
    service.keys = false;
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(service.lookups).toEqual([]);
  });

  it('leaves the sound alone when it is switched off', async () => {
    config.alerts.sound = false;
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(sounds).toEqual([]);
    expect(components).toHaveLength(1);
  });

  it('holds the alert back by the configured delay', async () => {
    vi.useFakeTimers();
    config.alerts.delayMs = 500;
    service.tagged.set('Cheater', [tag()]);

    engine.handleLine('ONLINE: Cheater');
    await engine.idle();
    expect(components).toHaveLength(0);

    vi.advanceTimersByTime(500);
    expect(components).toHaveLength(1);
    vi.useRealTimers();
  });

  it('warns once when a lookup fails outright', async () => {
    service.failWith = new BlacklistError('urchin', 'bad-key', 'nope');
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();
    engine.handleLine('ONLINE: Other');
    await engine.idle();

    expect(chat).toHaveLength(1);
    expect(chat[0]).toContain('rejected');
  });

  it('logs why a service failed, once for a whole roster', () => {
    logged = [];
    for (let i = 0; i < 16; i++) engine.reportError(new BlacklistError('seraph', 'network', 'getaddrinfo ENOTFOUND x'));
    expect(chat).toEqual([expect.stringContaining('Could not reach Seraph')]);
    expect(logged).toEqual([expect.stringMatching(/seraph.*ENOTFOUND/)]);
  });
});

describe('tab badges', () => {
  it('pushes a tagged player into the tab list', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(refreshed).toEqual(['Cheater']);
  });

  it('does not touch the tab list when badges are off', async () => {
    config.tabTags = false;
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(refreshed).toEqual([]);
  });

  it('reports the badge run for a cached player', () => {
    service.tagged.set('Cheater', [tag(), tag({ icon: 'C', color: '7', priority: 3 })]);
    expect(engine.badgesFor('Cheater')).toBe(`§c${GLYPH}§8[§7C§8]§r`);
    expect(engine.badgesFor('Innocent')).toBeNull();
  });

  it('renders the alert badge with the glyph', async () => {
    service.tagged.set('Sniper', [tag()]);
    engine.handleLine('ONLINE: Sniper');
    await engine.idle();

    expect(components[0].find(c => c.clickEvent)!.text).toContain(GLYPH);
  });

  // The alert cooldown is about not repeating a line; the badge has to stay on
  // the entry of a player who is standing right there either way.
  it('re-badges a player whose alert is still on cooldown', async () => {
    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();
    engine.handleLine('ONLINE: Cheater');
    await engine.idle();

    expect(components).toHaveLength(1);
    expect(refreshed).toEqual(['Cheater', 'Cheater']);
  });
});

describe('prefetch', () => {
  it('caches tags without alerting, so a caller can render them itself', async () => {
    service.tagged.set('Cheater', [tag()]);
    await engine.prefetch(['Cheater']);

    expect(components).toEqual([]);
    // With alerts off this is the only thing that puts a late tag on the tab.
    expect(refreshed).toEqual(['Cheater']);
    expect(service.lookups).toEqual([['Cheater']]);
    expect(engine.badgesFor('Cheater')).toBe(`§c${GLYPH}§r`);
  });

  it('reports a failed lookup instead of rejecting into its caller', async () => {
    service.failWith = new BlacklistError('urchin', 'bad-key', 'nope');
    await expect(engine.prefetch(['Cheater'])).resolves.toBeUndefined();
    expect(chat[0]).toContain('rejected');
  });
});

describe('alert ordering', () => {
  it('waits for the output it belongs under before alerting', async () => {
    const order: string[] = [];
    let release = (): void => undefined;
    settle = () => new Promise<void>((resolve) => {
      release = () => { order.push('ranking'); resolve(); };
    });
    engine = build();
    engine.start();

    service.tagged.set('Cheater', [tag()]);
    engine.handleLine('ONLINE: Cheater');
    await Promise.resolve();
    expect(components).toHaveLength(0);

    release();
    await engine.idle();
    order.push('alert');

    expect(components).toHaveLength(1);
    expect(order).toEqual(['ranking', 'alert']);
  });
});

describe('party chat', () => {
  beforeEach(() => {
    config.partyChat.enabled = true;
    config.partyChat.delayMs = 500;
  });

  it('forwards serious tags one message at a time', async () => {
    vi.useFakeTimers();
    service.tagged.set('One', [tag()]);
    service.tagged.set('Two', [tag({ display: 'Blatant Cheater', icon: 'BC' })]);

    engine.handleLine('ONLINE: One, Two');
    await engine.idle();

    expect(commands).toEqual(['/pc One [S] sniped me']);
    vi.advanceTimersByTime(500);
    expect(commands).toEqual(['/pc One [S] sniped me', '/pc Two [BC] sniped me']);
    vi.useRealTimers();
  });

  it('leaves soft tags out of the party message', async () => {
    service.tagged.set('Mild', [tag({ display: 'Caution', icon: 'C', priority: 3 })]);
    engine.handleLine('ONLINE: Mild');
    await engine.idle();

    expect(commands).toEqual([]);
    expect(components).toHaveLength(1);
  });

  it('sends nothing when party forwarding is off', async () => {
    config.partyChat.enabled = false;
    service.tagged.set('One', [tag()]);
    engine.handleLine('ONLINE: One');
    await engine.idle();

    expect(commands).toEqual([]);
  });
});

describe('check', () => {
  it('reports an untagged player in plain text', async () => {
    await engine.check('Innocent');
    expect(chat[0]).toContain('is not tagged');
    expect(components).toHaveLength(0);
  });

  it('prints the alert line for a tagged player', async () => {
    service.tagged.set('Cheater', [tag()]);
    await engine.check('Cheater');
    expect(components).toHaveLength(1);
  });

  it('asks for a key when neither service is configured', async () => {
    service.keys = false;
    await engine.check('Cheater');
    expect(chat[0]).toContain('No API key set');
  });
});

it('keeps a badge for the rest of the game after the lookup cache expired', () => {
  service.tagged.set('Cheater', [tag()]);
  const badge = engine.badgesFor('Cheater');
  service.tagged.clear();
  expect(engine.badgesFor('Cheater')).toBe(badge);

  engine.reset();
  expect(engine.badgesFor('Cheater')).toBeNull();
});
