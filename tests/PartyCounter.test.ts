import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { PartyCounter, shouldAnnounce } from '../plugins/party/PartyCounter';
import { parseGameJoin, isGameQuit } from '../plugins/_lib/PartyParser';
import { PartyCounterConfig } from '../plugins/party/types';

describe('game lobby parsing', () => {
  it('reads the lobby cap off a join line', () => {
    expect(parseGameJoin('Steve has joined (3/16)!')).toEqual({ max: 16 });
    expect(parseGameJoin('§bSteve§r§e has joined (3/16)!')).toEqual({ max: 16 });
  });

  it('ignores lines that are not lobby joins', () => {
    expect(parseGameJoin('klatsies joined the party.')).toBeNull();
    expect(parseGameJoin('You have joined FungiCat_48\'s party!')).toBeNull();
  });

  it('matches quit lines only', () => {
    expect(isGameQuit('Steve has quit!')).toBe(true);
    expect(isGameQuit('Steve has joined (3/16)!')).toBe(false);
  });
});

describe('shouldAnnounce', () => {
  it('needs at least two players', () => {
    expect(shouldAnnounce(1, 16)).toBe(false);
    expect(shouldAnnounce(2, 16)).toBe(true);
  });

  it('caps at one team', () => {
    expect(shouldAnnounce(4, 16)).toBe(true);
    expect(shouldAnnounce(5, 16)).toBe(false);
  });

  it('skips eight-player lobbies', () => {
    expect(shouldAnnounce(2, 8)).toBe(false);
  });

  it('says no before any lobby size is known', () => {
    expect(shouldAnnounce(2, 0)).toBe(false);
  });
});

describe('PartyCounter', () => {
  let config: PartyCounterConfig;
  let sendMessage: Mock<(text: string) => void>;
  let counter: PartyCounter;

  beforeEach(() => {
    vi.useFakeTimers();
    config = { enabled: true, announceJoins: true, announceLeaves: true, delayMs: 200 };
    sendMessage = vi.fn();
    counter = new PartyCounter({ getConfig: () => config, sendMessage });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function join(name: string, at = 3, max = 16) {
    counter.handleLine(`${name} has joined (${at}/${max})!`);
  }

  it('1. announces a party-sized burst of joins as one line', () => {
    join('a'); join('b'); join('c');
    vi.advanceTimersByTime(200);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toContain('Party of §b3 §7joined.');
  });

  it('2. stays quiet for a single join', () => {
    join('a');
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('3. stays quiet in an eight-player lobby', () => {
    join('a', 3, 8); join('b', 4, 8);
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('4. stays quiet when more than one team arrives at once', () => {
    for (const n of ['a', 'b', 'c', 'd', 'e']) join(n);
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('5. joins further apart than the delay are separate bursts', () => {
    join('a'); join('b');
    vi.advanceTimersByTime(200);
    join('c'); join('d');
    vi.advanceTimersByTime(200);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('6. announces leaves with their own wording', () => {
    join('a'); // establishes the lobby size
    vi.advanceTimersByTime(200);
    sendMessage.mockClear();

    counter.handleLine('a has quit!');
    counter.handleLine('b has quit!');
    vi.advanceTimersByTime(200);
    expect(sendMessage.mock.calls[0][0]).toContain('Party of §32 §7left.');
  });

  it('7. joins and leaves in the same burst print separate lines', () => {
    join('a'); join('b');
    counter.handleLine('c has quit!');
    counter.handleLine('d has quit!');
    vi.advanceTimersByTime(200);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls.map(c => c[0]).join('')).toContain('joined');
    expect(sendMessage.mock.calls.map(c => c[0]).join('')).toContain('left');
  });

  it('8. honours the joinEnabled toggle but still learns the lobby size', () => {
    config.announceJoins = false;
    join('a'); join('b');
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();

    counter.handleLine('a has quit!');
    counter.handleLine('b has quit!');
    vi.advanceTimersByTime(200);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('9. honours the leaveEnabled toggle', () => {
    config.announceLeaves = false;
    join('a');
    counter.handleLine('b has quit!');
    counter.handleLine('c has quit!');
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('10. does nothing at all while disabled', () => {
    config.enabled = false;
    join('a'); join('b'); join('c');
    vi.advanceTimersByTime(500);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('11. uses the configured delay', () => {
    config.delayMs = 400;
    join('a'); join('b');
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('12. reset drops pending counts and the lobby size', () => {
    join('a'); join('b');
    counter.reset();
    vi.advanceTimersByTime(200);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
