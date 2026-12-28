import { describe, it, expect } from 'vitest';
import {
  extractText, isGameEnd, isGameStart, mentionsName,
  parseLobbyChat, parseLobbyJoin, parseMainLobbyJoin, parseWhoList, stripColor,
} from '../plugins/_lib/ChatParser';

describe('extractText', () => {
  it('flattens a nested chat component', () => {
    const message = JSON.stringify({
      text: '',
      extra: [{ text: 'ONLINE: ' }, { text: 'Alice, ', extra: [{ text: 'Bob' }] }],
    });
    expect(extractText(message)).toBe('ONLINE: Alice, Bob');
  });

  it('strips colour codes', () => {
    expect(extractText(JSON.stringify({ text: '§aHello §cWorld' }))).toBe('Hello World');
  });

  it('falls back to the raw string when the payload is not JSON', () => {
    expect(extractText('§eplain text')).toBe('plain text');
  });

  it('survives a null component', () => {
    expect(extractText(JSON.stringify({ text: 'a', extra: [null] }))).toBe('a');
  });
});

describe('stripColor', () => {
  it('removes every formatting code', () => {
    expect(stripColor('§l§nBold§r plain')).toBe('Bold plain');
  });
});

describe('parseWhoList', () => {
  it('splits a /who reply into usernames', () => {
    expect(parseWhoList('ONLINE: Alice, Bob_2, Cha_rlie')).toEqual(['Alice', 'Bob_2', 'Cha_rlie']);
  });

  it('ignores entries that are not valid Minecraft names', () => {
    expect(parseWhoList('ONLINE: Alice, [MVP+] Bob, ')).toEqual(['Alice']);
  });

  it('returns null for unrelated lines', () => {
    expect(parseWhoList('Alice: ONLINE: hi')).toBeNull();
    expect(parseWhoList('You are now in a party.')).toBeNull();
  });
});

describe('parseLobbyChat', () => {
  it('is quick with a line full of brackets', () => {
    const start = Date.now();
    expect(parseLobbyChat('[a]'.repeat(80) + '!')).toBeNull();
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('reads sender and message past the rank tags', () => {
    expect(parseLobbyChat('[MVP++] Alice: gg wp')).toEqual({ sender: 'Alice', message: 'gg wp' });
  });

  it('handles an unranked player', () => {
    expect(parseLobbyChat('Bob: hello')).toEqual({ sender: 'Bob', message: 'hello' });
  });

  it('rejects whispers, guild and party chat', () => {
    expect(parseLobbyChat('From [MVP+] Alice: hey')).toBeNull();
    expect(parseLobbyChat('Guild > Alice: hey')).toBeNull();
    expect(parseLobbyChat('Party > Alice: hey')).toBeNull();
  });

  it('rejects system lines', () => {
    expect(parseLobbyChat('Sending you to mini123M!')).toBeNull();
  });

  it("reads Hypixel's » separator as well as a colon", () => {
    expect(parseLobbyChat('[MVP+] Alice » gg')).toEqual({ sender: 'Alice', message: 'gg' });
  });

  it('handles stacked tags such as a rank plus a guild tag', () => {
    expect(parseLobbyChat('[MVP++] [OWNER] Alice: hi')).toEqual({ sender: 'Alice', message: 'hi' });
  });

  it('ignores senders too short to be a Minecraft name', () => {
    expect(parseLobbyChat('Me: hello')).toBeNull();
  });
});

describe('mentionsName', () => {
  it('matches the name as a whole word, case-insensitively', () => {
    expect(mentionsName('nice shot Notch', 'notch')).toBe(true);
    expect(mentionsName('Notch, hi', 'Notch')).toBe(true);
  });

  it('does not match a name embedded in a longer word', () => {
    expect(mentionsName('Notchy is here', 'Notch')).toBe(false);
    expect(mentionsName('xxNotch', 'Notch')).toBe(false);
  });

  it('is false for an empty self name', () => {
    expect(mentionsName('anything', '')).toBe(false);
  });
});

describe('phase lines', () => {
  const DIVIDER = '▬'.repeat(64);

  it('detects the classic game start sentence', () => {
    expect(isGameStart('Protect your bed and destroy the enemy beds.')).toBe(true);
    expect(isGameStart('Bed Destroyed')).toBe(false);
  });

  it('detects the divider-and-title banner the dream modes use instead', () => {
    expect(isGameStart('Bed Wars Rush', DIVIDER)).toBe(true);
    expect(isGameStart('Bed Wars Lucky Blocks', DIVIDER)).toBe(true);
    expect(isGameStart('Bed Wars', DIVIDER)).toBe(true);
  });

  it('detects that banner inside a single multi-line message too', () => {
    expect(isGameStart(`${DIVIDER}\n     Bed Wars Ultimate\n  Protect your stuff`)).toBe(true);
  });

  it('needs the divider — a bare title is not a game start', () => {
    expect(isGameStart('Bed Wars')).toBe(false);
    expect(isGameStart('Bed Wars', 'Alice: bed wars is fun')).toBe(false);
  });

  it('does not fire on an unrelated title under a divider', () => {
    expect(isGameStart('Reward Summary', DIVIDER)).toBe(false);
  });

  it('does not take the banner of a game that just ended for a new one', () => {
    expect(isGameStart('Alice: gg', `${DIVIDER}\n  Bed Wars\n\n  1st Killer - Alice - 3\n${DIVIDER}`)).toBe(false);
  });

  it('detects a pre-game lobby join', () => {
    expect(parseLobbyJoin('Alice has joined (3/16)!')).toBe('Alice');
    expect(parseLobbyJoin('Alice joined')).toBeNull();
  });

  it('reads the main-lobby banner, decorated or not', () => {
    expect(parseMainLobbyJoin('[MVP+] Alice joined the lobby!')).toBe('Alice');
    expect(parseMainLobbyJoin('Alice joined the lobby!')).toBe('Alice');
    expect(parseMainLobbyJoin(' >>> [MVP++] Alice joined the lobby! <<<')).toBe('Alice');
  });

  it('rejects a chat message that only quotes the banner', () => {
    expect(parseMainLobbyJoin('Bob: Alice joined the lobby!')).toBeNull();
    expect(parseMainLobbyJoin('Party > [MVP+] Bob: Alice joined the lobby!')).toBeNull();
    expect(parseMainLobbyJoin('Alice has joined (3/16)!')).toBeNull();
  });

  it('detects the end of a game', () => {
    expect(isGameEnd('1st Killer - Alice - 12')).toBe(true);
    expect(isGameEnd('                    Winner!')).toBe(true);
    expect(isGameEnd('Alice: gg')).toBe(false);
  });

  it('does not mistake a mid-game bed break for the end of the game', () => {
    expect(isGameEnd('BED DESTRUCTION > Red Bed was destroyed by Alice!')).toBe(false);
  });

  it('detects the reward summary banner', () => {
    expect(isGameEnd(`${DIVIDER}\n                    Reward Summary`)).toBe(true);
  });
});
