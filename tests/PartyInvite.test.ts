import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { PartyEngine } from '../plugins/party/PartyEngine';
import { parsePartyInvite } from '../plugins/_lib/PartyParser';
import { PartyConfig } from '../plugins/party/types';

describe('parsePartyInvite', () => {
  it('reads the inviter off an invite aimed at us', () => {
    expect(parsePartyInvite('FungiCat_48 has invited you to join their party!')).toBe('FungiCat_48');
    expect(parsePartyInvite('[MVP++] sbud has invited you to join their party!')).toBe('sbud');
  });

  it('tolerates the one-line form with the countdown attached', () => {
    expect(parsePartyInvite(
      '[MVP+] Alice has invited you to join their party! You have 60 seconds to accept.',
    )).toBe('Alice');
  });

  it('ignores invites we sent and every other party line', () => {
    expect(parsePartyInvite('You invited [MVP+] Alice to the party! They have 60 seconds to accept.')).toBeNull();
    expect(parsePartyInvite('You have 60 seconds to accept. Click here to join!')).toBeNull();
    expect(parsePartyInvite('Alice joined the party.')).toBeNull();
  });
});

describe('PartyEngine invites', () => {
  let config: PartyConfig;
  let sendCommand: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let showStats: ReturnType<typeof vi.fn>;
  let bus: PacketBus;
  let engine: PartyEngine;
  let now: number;

  beforeEach(() => {
    config = {
      enabled: true,
      counter: { enabled: false, announceJoins: false, announceLeaves: false, delayMs: 200 },
      inviteStats: true,
      acceptCommand: true,
    };
    now = 1_000;
    sendCommand = vi.fn();
    sendMessage = vi.fn();
    showStats = vi.fn().mockResolvedValue(undefined);
    bus = new PacketBus(false);
    engine = new PartyEngine({
      getConfig: () => config,
      sendCommand,
      sendMessage,
      showStats: (username: string) => showStats(username) as Promise<void>,
      now: () => now,
    });
    engine.subscribe(bus);
    engine.start();
  });

  async function chat(message: string): Promise<void> {
    await bus.dispatch(bus.createEvent('s2c', 'chat', {
      message: JSON.stringify({ text: message }),
      position: 0,
    }));
  }

  it('1. shows the inviter\'s stats on an invite', async () => {
    await chat('[MVP+] Alice has invited you to join their party!');
    expect(showStats).toHaveBeenCalledWith('Alice');
  });

  it('2. leaves stats alone when the lookup is switched off', async () => {
    config.inviteStats = false;
    await chat('Alice has invited you to join their party!');
    expect(showStats).not.toHaveBeenCalled();
  });

  it('3. still tracks invites when chat syncing is off', async () => {
    config.enabled = false;
    await chat('Alice has invited you to join their party!');
    engine.accept();
    expect(sendCommand).toHaveBeenCalledWith('/party accept Alice');
  });

  it('4. accepts the most recent invite', async () => {
    await chat('Alice has invited you to join their party!');
    await chat('Bob has invited you to join their party!');
    engine.accept();
    expect(sendCommand).toHaveBeenLastCalledWith('/party accept Bob');
  });

  it('5. accepts a named player without any invite on record', () => {
    engine.accept('Carol');
    expect(sendCommand).toHaveBeenCalledWith('/party accept Carol');
  });

  it('6. complains when there is nothing to accept', () => {
    engine.accept();
    expect(sendCommand).not.toHaveBeenCalled();
    expect(sendMessage.mock.calls[0][0]).toContain('No party invite');
  });

  it('7. refuses an invite Hypixel has already dropped', async () => {
    await chat('Alice has invited you to join their party!');
    now += 61_000;
    engine.accept();
    expect(sendCommand).not.toHaveBeenCalled();
    expect(sendMessage.mock.calls[0][0]).toContain('expired');
  });

  it('8. does not reuse an invite it already accepted', async () => {
    await chat('Alice has invited you to join their party!');
    engine.accept();
    engine.accept();
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toContain('No party invite');
  });

  it('9. keeps a failed stats lookup out of the chat handler', async () => {
    showStats.mockRejectedValue(new Error('rate limited'));
    await expect(chat('Alice has invited you to join their party!')).resolves.toBeUndefined();
  });

  it('10. forgets the invite on disconnect', async () => {
    await chat('Alice has invited you to join their party!');
    engine.stop();
    engine.accept();
    expect(sendCommand).not.toHaveBeenCalled();
  });
});
