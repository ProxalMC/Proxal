import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { LanyardApi, LanyardError, parsePresence } from '../plugins/spotify/LanyardApi';
import { SpotifyEngine } from '../plugins/spotify/SpotifyEngine';
import {
  formatAnnouncement, formatIdle, formatPartyReply, formatTrack,
} from '../plugins/spotify/SpotifyFormatter';
import { ChatComponent } from '../src/core/MenuUi';
import { applyStep, renderSection, SECTIONS } from '../plugins/spotify/ConfigMenu';
import { parsePartyMessage } from '../plugins/_lib/PartyParser';
import type { JsonResult } from '../src/utils/http';
import { SpotifyConfig, SpotifyTrack } from '../plugins/spotify/types';
import { commandRig, defaultsOf } from './helpers/plugin';
import { spotifyCommand } from '../plugins/spotify/Command';

/** Every section of the menu, in order — what the old one-screen menu showed. */
function renderMenu(c: SpotifyConfig): ChatComponent[] {
  return SECTIONS.flatMap(section => renderSection(c, section));
}

const TRACK: SpotifyTrack = {
  id: 'track-1',
  song: 'Bohemian Rhapsody',
  artist: 'Queen',
  album: 'A Night at the Opera',
};

function lanyardBody(track: SpotifyTrack | null): unknown {
  if (!track) return { success: true, data: { listening_to_spotify: false } };
  return {
    success: true,
    data: {
      listening_to_spotify: true,
      spotify: {
        track_id: track.id, song: track.song, artist: track.artist, album: track.album,
      },
    },
  };
}

function freshConfig(): SpotifyConfig {
  const cfg = defaultsOf<SpotifyConfig>('spotify');
  cfg.userId = '123456789012345678';
  return cfg;
}

describe('parsePresence', () => {
  it('reads the track off a listening presence', () => {
    expect(parsePresence(lanyardBody(TRACK))).toEqual(TRACK);
  });

  it('is null while the account is not listening', () => {
    expect(parsePresence(lanyardBody(null))).toBeNull();
  });

  it('is null for a failed or malformed payload', () => {
    expect(parsePresence({ success: false })).toBeNull();
    expect(parsePresence(null)).toBeNull();
    expect(parsePresence({ success: true, data: { listening_to_spotify: true } })).toBeNull();
  });

  it('falls back to song and artist when Lanyard omits the track id', () => {
    const body = {
      success: true,
      data: { listening_to_spotify: true, spotify: { song: 'Song', artist: 'Artist' } },
    };
    expect(parsePresence(body)).toEqual({ id: 'Song-Artist', song: 'Song', artist: 'Artist', album: '' });
  });
});

describe('LanyardApi', () => {
  function api(response: JsonResult): LanyardApi {
    return new LanyardApi({ get: async () => response });
  }

  it('returns the track on a 200', async () => {
    expect(await api({ status: 200, body: lanyardBody(TRACK) }).fetchTrack('1')).toEqual(TRACK);
  });

  it('calls out an account Lanyard has never seen', async () => {
    await expect(api({ status: 404, body: null }).fetchTrack('1'))
      .rejects.toMatchObject({ kind: 'not-found' });
  });

  it('separates rate limits from other failures', async () => {
    await expect(api({ status: 429, body: null }).fetchTrack('1'))
      .rejects.toMatchObject({ kind: 'rate-limited' });
    await expect(api({ status: 503, body: null }).fetchTrack('1'))
      .rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('reports a dead connection as a network error', async () => {
    const dead = new LanyardApi({ get: async () => { throw new Error('ECONNRESET'); } });
    await expect(dead.fetchTrack('1')).rejects.toBeInstanceOf(LanyardError);
  });
});

describe('formatting', () => {
  let cfg: SpotifyConfig;

  beforeEach(() => {
    cfg = freshConfig();
  });

  it('writes song then artist by default', () => {
    expect(formatTrack(TRACK, cfg)).toBe('§aBohemian Rhapsody §8- §fQueen');
  });

  it('leads with the note from the icon pack, unless a prefix is set', () => {
    expect(formatTrack(TRACK, cfg, () => '♪')).toBe('§a♪ §aBohemian Rhapsody §8- §fQueen');
    cfg.actionbar.prefix = 'Now';
    expect(formatTrack(TRACK, cfg, () => '♪')).toBe(formatTrack(TRACK, cfg));
  });

  it('follows the configured layout', () => {
    cfg.actionbar.layout = 'artist-song';
    expect(formatTrack(TRACK, cfg)).toBe('§fQueen §8- §aBohemian Rhapsody');

    cfg.actionbar.layout = 'song-only';
    expect(formatTrack(TRACK, cfg)).toBe('§aBohemian Rhapsody');

    cfg.actionbar.layout = 'artist-only';
    expect(formatTrack(TRACK, cfg)).toBe('§fQueen');
  });

  it('appends the album and a prefix when asked', () => {
    cfg.actionbar.album = true;
    cfg.actionbar.prefix = 'SPOTIFY';
    cfg.actionbar.separator = '|';
    expect(formatTrack(TRACK, cfg))
      .toBe('§7SPOTIFY §8| §aBohemian Rhapsody §8| §fQueen §8| §7A Night at the Opera');
  });

  it('names an empty field rather than leaving a gap', () => {
    expect(formatTrack({ id: 'x', song: '', artist: '', album: '' }, cfg))
      .toBe('§aUnknown song §8- §fUnknown artist');
  });

  it('has no idle line when the idle text is empty', () => {
    expect(formatIdle(cfg)).toBe('§7Nothing playing');
    cfg.actionbar.idleText = '';
    expect(formatIdle(cfg)).toBe('');
  });

  it('announces with its own prefix, on the action bar layout', () => {
    expect(formatAnnouncement(TRACK, cfg))
      .toBe('§7Now playing §8- §aBohemian Rhapsody §8- §fQueen');
  });

  it('strips colours out of the party reply', () => {
    expect(formatPartyReply({ ...TRACK, song: '§cRed §lSong' }))
      .toBe('I am currently listening to "Red Song" by Queen.');
    expect(formatPartyReply(null)).toBe('I am not listening to anything on Spotify right now.');
  });

  it('cuts a party reply down to a length Hypixel accepts', () => {
    const reply = formatPartyReply({ ...TRACK, song: 'x'.repeat(400) });
    expect(reply.length).toBeLessThanOrEqual(252);
    expect(reply.endsWith('...')).toBe(true);
  });
});

describe('parsePartyMessage', () => {
  it('reads sender and text off a party line', () => {
    expect(parsePartyMessage('Party > [MVP+] Alice: !song'))
      .toEqual({ sender: 'Alice', text: '!song' });
    expect(parsePartyMessage('Party > Bob: hello there'))
      .toEqual({ sender: 'Bob', text: 'hello there' });
  });

  it('skips a guild tag behind the name', () => {
    expect(parsePartyMessage('Party > [MVP++] Carol [Proxal]: !song'))
      .toEqual({ sender: 'Carol', text: '!song' });
  });

  it('ignores lines that are not party chat', () => {
    expect(parsePartyMessage('Guild > Alice: !song')).toBeNull();
    expect(parsePartyMessage('Alice: !song')).toBeNull();
    expect(parsePartyMessage('Party > Alice joined the party.')).toBeNull();
  });
});

describe('SpotifyEngine', () => {
  let cfg: SpotifyConfig;
  let chat: string[];
  let commands: string[];
  let track: SpotifyTrack | null;
  let failure: Error | null;
  let engine: SpotifyEngine;
  let bus: PacketBus;

  function build(): SpotifyEngine {
    return new SpotifyEngine({
      getConfig: () => cfg,
      api: {
        fetchTrack: async () => {
          if (failure) throw failure;
          return track;
        },
      } as unknown as LanyardApi,
      sendChat: (lines) => chat.push(...lines),
      sendCommand: (command) => commands.push(command),
      log: { error: () => undefined },
    });
  }

  /** Feeds one server chat line through the bus, as the proxy would. */
  async function say(text: string): Promise<void> {
    await bus.dispatch(bus.createEvent('s2c', 'chat', {
      message: JSON.stringify({ text }),
      position: 0,
    }));
  }

  beforeEach(() => {
    cfg = freshConfig();
    chat = [];
    commands = [];
    track = TRACK;
    failure = null;
    bus = new PacketBus(false);
    engine = build();
    engine.subscribe(bus);
  });

  it('puts the track on the bar after the first poll', async () => {
    engine.start();
    await engine.idle();

    expect(engine.actionbarSegment()).toBe('§aBohemian Rhapsody §8- §fQueen');
  });

  it('shows nothing while the bar is off or it is stopped', async () => {
    engine.start();
    await engine.idle();

    cfg.actionbar.enabled = false;
    expect(engine.actionbarSegment()).toBeNull();

    cfg.actionbar.enabled = true;
    engine.stop();
    expect(engine.actionbarSegment()).toBeNull();
  });

  it('falls back to the idle line only when that is turned on', async () => {
    track = null;
    engine.start();
    await engine.idle();
    expect(engine.actionbarSegment()).toBeNull();

    cfg.actionbar.whenIdle = true;
    expect(engine.actionbarSegment()).toBe('§7Nothing playing');
  });

  it('asks for a user ID once, not on every poll', async () => {
    cfg.userId = '';
    engine.start();
    await engine.idle();
    await engine.refresh();

    expect(chat).toHaveLength(1);
    expect(chat[0]).toContain('/proxal sp user');
  });

  it('keeps the last track through a failed poll', async () => {
    engine.start();
    await engine.idle();

    failure = new LanyardError('network', 'down');
    await engine.refresh();

    expect(engine.actionbarSegment()).toBe('§aBohemian Rhapsody §8- §fQueen');
    expect(chat[0]).toContain('Could not reach Lanyard');
  });

  it('announces a track once, and only when the track changes', async () => {
    cfg.announce.enabled = true;
    engine.start();
    await engine.idle();
    expect(chat).toEqual(['§7Now playing §8- §aBohemian Rhapsody §8- §fQueen']);

    await engine.refresh();
    expect(chat).toHaveLength(1);

    track = { id: 'track-2', song: 'Under Pressure', artist: 'Queen', album: '' };
    await engine.refresh();
    expect(chat).toHaveLength(2);
    expect(chat[1]).toContain('Under Pressure');
  });

  it('announces the stop only when asked to', async () => {
    cfg.announce.enabled = true;
    engine.start();
    await engine.idle();
    chat = [];

    track = null;
    await engine.refresh();
    expect(chat).toEqual([]);

    track = TRACK;
    await engine.refresh();
    cfg.announce.onStopped = true;
    track = null;
    await engine.refresh();
    expect(chat).toContain('§7Playback stopped');
  });

  it('answers !song in party chat with what is playing', async () => {
    cfg.partySong = true;
    engine.start();
    await engine.idle();

    await say('Party > [MVP+] Alice: !song');
    await engine.idle();

    expect(commands).toEqual(['/pc I am currently listening to "Bohemian Rhapsody" by Queen.']);
  });

  it('holds a second !song back until the cooldown is over', async () => {
    vi.useFakeTimers();
    try {
      cfg.partySong = true;
      engine.start();
      await engine.idle();

      await say('Party > Alice: !song');
      await engine.idle();
      await say('Party > Bob: !song');
      await engine.idle();
      expect(commands).toHaveLength(1);

      vi.advanceTimersByTime(3000);
      await say('Party > Bob: !song');
      await engine.idle();
      expect(commands).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays quiet on !song when the answer is turned off, or the line is not party chat', async () => {
    engine.start();
    await engine.idle();

    await say('Party > Alice: !song');
    await engine.idle();
    expect(commands).toEqual([]);

    cfg.partySong = true;
    await say('Alice: !song');
    await say('Guild > Alice: !song');
    await engine.idle();
    expect(commands).toEqual([]);
  });

  it('polls on its own timer, no faster than Lanyard allows', async () => {
    vi.useFakeTimers();
    try {
      let polls = 0;
      cfg.refreshMs = 1; // below the floor on purpose
      engine = new SpotifyEngine({
        getConfig: () => cfg,
        api: { fetchTrack: async () => { polls++; return TRACK; } } as unknown as LanyardApi,
        sendChat: (lines) => chat.push(...lines),
        sendCommand: (command) => commands.push(command),
        log: { error: () => undefined },
      });

      engine.start();
      vi.advanceTimersByTime(12_000);
      await engine.idle();
      // One on start, then one every five seconds — not one per millisecond.
      expect(polls).toBe(3);

      engine.stop();
      vi.advanceTimersByTime(20_000);
      await engine.idle();
      expect(polls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Spotify config menu', () => {
  let cfg: SpotifyConfig;

  beforeEach(() => {
    cfg = freshConfig();
  });

  it('cycles a choice field in both directions, wrapping around', () => {
    expect(applyStep(cfg, 'actionbar.layout', 'up')).toBe(true);
    expect(cfg.actionbar.layout).toBe('artist-song');

    expect(applyStep(cfg, 'actionbar.layout', 'down')).toBe(true);
    expect(cfg.actionbar.layout).toBe('song-artist');

    applyStep(cfg, 'actionbar.layout', 'down');
    expect(cfg.actionbar.layout).toBe('artist-only');
  });

  it('cycles colours per field', () => {
    applyStep(cfg, 'colors.song', 'up');
    expect(cfg.colors.song).toBe('§b');
    expect(applyStep(cfg, 'colors.nonsense', 'up')).toBe(false);
  });

  it('steps the refresh ladder and stops at its ends', () => {
    applyStep(cfg, 'refreshMs', 'down');
    expect(cfg.refreshMs).toBe(10_000);
    applyStep(cfg, 'refreshMs', 'down');
    applyStep(cfg, 'refreshMs', 'down');
    expect(cfg.refreshMs).toBe(5000);
  });

  it('toggles booleans and refuses everything else', () => {
    expect(applyStep(cfg, 'partySong', 'toggle')).toBe(true);
    expect(cfg.partySong).toBe(true);
    expect(applyStep(cfg, 'partySong', 'up')).toBe(false);
    expect(applyStep(cfg, 'actionbar.layout', 'toggle')).toBe(false);
    expect(applyStep(cfg, 'nope', 'toggle')).toBe(false);
  });

  it('adopts the list again after a hand-edited value', () => {
    cfg.actionbar.separator = '¤';
    applyStep(cfg, 'actionbar.separator', 'up');
    expect(cfg.actionbar.separator).toBe('-');
  });

  it('renders every setting as a clickable row', () => {
    const menu = renderMenu(cfg);
    const commands = menu
      .map(c => c.clickEvent?.value)
      .filter((v): v is string => typeof v === 'string');

    expect(commands).toContain('/proxal sp off');
    expect(commands).toContain('/proxal sp set actionbar.layout up');
    expect(commands).toContain('/proxal sp set colors.song down');
    expect(commands.some(c => c.startsWith('/proxal sp user'))).toBe(true);
  });
});

describe('/proxal sp', () => {
  it('saves a Discord user, but only by number, and shows what is playing', async () => {
    const spotify = { refresh: vi.fn(async () => {}), onConfigChanged: vi.fn(), describe: () => ['playing'] };
    const rig = commandRig<SpotifyConfig>('spotify', (ctx, args) => spotifyCommand(ctx, spotify, args));
    await rig.type('/proxal sp user someone');
    expect(rig.text()).toContain('Usage');
    expect(rig.save).not.toHaveBeenCalled();
    await rig.type('/proxal sp user 123456789');
    expect(rig.config.userId).toBe('123456789');
    expect(rig.save).toHaveBeenCalledOnce();
    expect(spotify.onConfigChanged).toHaveBeenCalledOnce();
    await rig.type('/proxal sp refresh');
    expect(spotify.refresh).toHaveBeenCalledOnce();
    expect(rig.text()).toContain('playing');
  });
});
