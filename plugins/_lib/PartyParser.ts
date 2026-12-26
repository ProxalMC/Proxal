/**
 * A pre-game lobby join line — "Foo has joined (3/16)!". Returns the lobby's
 * player cap, which tells the counter how big a full team is.
 */
export function parseGameJoin(text: string): { max: number } | null {
  const match = text.trim().match(/ has joined \((\d+)\/(\d+)\)!$/);
  return match ? { max: parseInt(match[2], 10) } : null;
}

/** A pre-game lobby quit line — "Foo has quit!". */
export function isGameQuit(text: string): boolean {
  return / has quit!$/.test(text.trim());
}

/**
 * Hypixel writes names with their rank in front — "[MVP++] sbud" — and some
 * players carry more than one bracketed prefix, so every name pattern has to
 * tolerate a run of them.
 */
const NAME = String.raw`(?:\[[^\]]+\]\s*)*[A-Za-z0-9_]{1,16}`;

export interface PartyMessage {
  sender: string;
  text: string;
}

/**
 * A line somebody said in party chat — "Party > [MVP+] Alice: !song". The
 * guild tag some ranks carry sits *behind* the name, so it is skipped too.
 */
export function parsePartyMessage(text: string): PartyMessage | null {
  const match = new RegExp(
    String.raw`^Party >\s*(?:\[[^\]]+\]\s*)*([A-Za-z0-9_]{1,16})(?:\s*\[[^\]]+\])?:\s*(.+)$`,
  ).exec(text.trim());
  if (!match) return null;
  return { sender: match[1], text: match[2].trim() };
}

/**
 * A party invite aimed at us — "[MVP+] Alice has invited you to join their
 * party!". Returns the inviter's plain name. Hypixel prints the invite as part
 * of a banner whose other lines ("You have 60 seconds to accept.") carry no
 * name, and the line about *us* inviting somebody else reads "You invited ...",
 * so neither can be mistaken for this one.
 */
export function parsePartyInvite(text: string): string | null {
  const match = new RegExp(
    String.raw`^(?:\[[^\]]+\]\s*)*([A-Za-z0-9_]{1,16})\s+has invited you to join their party!`,
  ).exec(text.trim());
  return match ? match[1] : null;
}

/** True when `text` announces that we joined (or someone joined) a party. */
export function isPartyJoin(text: string): boolean {
  const trimmed = text.trim();
  return new RegExp(`^You have joined ${NAME}'s party!$`).test(trimmed)
    || /^You'll be partying with: .+$/.test(trimmed)
    || new RegExp(`^${NAME} joined the party\\.$`).test(trimmed);
}

/**
 * True when `text` announces that we left a party. Deliberately excludes
 * "You are not currently in a party.", which is a query response (e.g. to
 * /party) rather than a leave event, and fires repeatedly on its own.
 */
export function isPartyLeave(text: string): boolean {
  const trimmed = text.trim();
  return /^You left the party\.$/.test(trimmed)
    || /^You have been removed from the party.*$/.test(trimmed)
    || /^You have been kicked from the party.*$/.test(trimmed)
    || /^The party was disbanded.*$/.test(trimmed)
    || new RegExp(`^${NAME} has disbanded the party!$`).test(trimmed);
}
