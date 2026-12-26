import { describe, it, expect } from 'vitest';
import { isPartyJoin, isPartyLeave } from '../plugins/_lib/PartyParser';

describe('isPartyJoin', () => {
  it('matches joining someone else\'s party', () => {
    expect(isPartyJoin("You have joined FungiCat_48's party!")).toBe(true);
  });

  it('matches the leader\'s confirmation after an invite is accepted', () => {
    expect(isPartyJoin("You'll be partying with: klatsies")).toBe(true);
  });

  it('matches another member joining our party', () => {
    expect(isPartyJoin('klatsies joined the party.')).toBe(true);
  });

  it('matches the real lines Hypixel sends, rank prefix and all', () => {
    expect(isPartyJoin("You have joined [MVP++] sbud's party!")).toBe(true);
    expect(isPartyJoin("You have joined [VIP+] ccsanad's party!")).toBe(true);
    expect(isPartyJoin('[MVP+] Wizard377 joined the party.')).toBe(true);
    expect(isPartyJoin("You'll be partying with: [MVP+] krepwifhat, [MVP++] OnlyChens, Sa8c")).toBe(true);
  });

  it('ignores unrelated lines', () => {
    expect(isPartyJoin('You are not currently in a party.')).toBe(false);
    expect(isPartyJoin('Party > klatsies: hello')).toBe(false);
    expect(isPartyJoin('[MVP+] Steve joined the lobby!')).toBe(false);
    expect(isPartyJoin('[MVP+] Steve invited [MVP+] Wizard377 to the party! They have 60 seconds to accept.')).toBe(false);
    expect(isPartyJoin('Wizard377 is already in the party.')).toBe(false);
  });
});

describe('isPartyLeave', () => {
  it('matches leaving voluntarily', () => {
    expect(isPartyLeave('You left the party.')).toBe(true);
  });

  it('matches being kicked or removed', () => {
    expect(isPartyLeave('You have been removed from the party by Steve.')).toBe(true);
    expect(isPartyLeave('You have been kicked from the party by Steve.')).toBe(true);
  });

  it('matches a disband', () => {
    expect(isPartyLeave('The party was disbanded because all invites expired and the party was empty.')).toBe(true);
  });

  it('matches a leader disbanding the party', () => {
    expect(isPartyLeave('[MVP+] Steve has disbanded the party!')).toBe(true);
    expect(isPartyLeave('[MVP++] Lexks21 has disbanded the party!')).toBe(true);
  });

  it('does not treat the status query as a leave event', () => {
    expect(isPartyLeave('You are not currently in a party.')).toBe(false);
  });

  it('leaves us in party chat when someone else leaves', () => {
    expect(isPartyLeave('[MVP++] met1bo has left the party.')).toBe(false);
    expect(isPartyLeave('The party was transferred to [MVP+] Steve because [MVP++] OnlyChens left')).toBe(false);
  });

  it('ignores a player merely talking about a disband', () => {
    expect(isPartyLeave('[553✫] [MVP++] Vmwa: UrchinFalseTags disbanded the p cuz Lz3uu cried')).toBe(false);
  });
});
