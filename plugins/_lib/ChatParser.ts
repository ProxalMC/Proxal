/** Strips §-codes so patterns match regardless of Hypixel's colouring. */
export function stripColor(text: string): string {
  return text.replace(/§./g, '');
}

interface ChatNode {
  text?: string;
  extra?: ChatNode[];
  [key: string]: unknown;
}

/** Flattens a 1.8 chat component (or a bare string) into plain text. */
export function extractText(message: string): string {
  let node: unknown;
  try {
    node = JSON.parse(message);
  } catch {
    return stripColor(message);
  }
  return stripColor(walk(node));
}

function walk(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(walk).join('');

  const obj = node as ChatNode;
  let out = typeof obj.text === 'string' ? obj.text : '';
  if (Array.isArray(obj.extra)) out += obj.extra.map(walk).join('');
  return out;
}

const WHO_PATTERN = /^ONLINE:\s*(.+)$/;
const NAME_PATTERN = /^[A-Za-z0-9_]{1,16}$/;

/** Parses Hypixel's `/who` reply into usernames, or null if the line is not one. */
export function parseWhoList(line: string): string[] | null {
  const match = WHO_PATTERN.exec(line.trim());
  if (!match) return null;

  const names = match[1]
    .split(',')
    .map(n => n.trim())
    .filter(n => NAME_PATTERN.test(n));

  return names.length > 0 ? names : null;
}

export interface LobbyMessage {
  sender: string;
  message: string;
}

// Rank tags first ("[MVP++] ", "[VIP] [GUILD] "), then the name, then either the
// plain ": " separator or Hypixel's " » ". Names are 3-16 characters, which also
// keeps short system words from parsing as a sender. Guild/party/whisper lines
// carry their own prefix word and are rejected below.
const CHAT_PATTERN = /^(?:\[[^\]]*\]\s*)*([A-Za-z0-9_]{3,16})(?::| »)\s?(.*)$/;
const NON_LOBBY_PREFIXES = ['From ', 'To ', 'Guild >', 'Party >', 'Officer >', 'Co-op >'];

/** Public lobby/pre-game chat only — whispers, guild and party chat return null. */
export function parseLobbyChat(line: string): LobbyMessage | null {
  const trimmed = line.trim();
  if (NON_LOBBY_PREFIXES.some(prefix => trimmed.startsWith(prefix))) return null;

  const match = CHAT_PATTERN.exec(trimmed);
  if (!match) return null;
  return { sender: match[1], message: match[2] };
}

/** True when `text` names the player as a whole word, case-insensitively. */
export function mentionsName(text: string, selfName: string): boolean {
  if (!selfName) return false;
  const escaped = selfName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}($|[^A-Za-z0-9_])`, 'i').test(text);
}

/** The ▬ rule Hypixel draws above and below its banners. */
function isDivider(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 20 && /^▬+$/.test(trimmed);
}

/** Mode titles that sit directly under the divider on the game-start banner. */
const START_TITLES = [
  'Bed Wars Lucky Blocks',
  'Bed Wars Ultimate',
  'Bed Wars Swappage',
  'Bed Wars Duels',
  'Bed Wars Rush',
  'Bed Wars',
];

const START_SENTENCE = 'Protect your bed and destroy the enemy beds';

/**
 * True on the banner that opens a BedWars game.
 *
 * Two detectors, because neither covers everything: the classic sentence is
 * absent in the dream modes, and the divider-plus-title banner needs the line
 * before it — which may arrive in the same multi-line message or in the
 * previous one, so `previous` carries the last message seen. Only its last line
 * counts: a whole banner in there has been dealt with, and may be that of an end.
 */
export function isGameStart(message: string, previous = ''): boolean {
  if (message.includes(START_SENTENCE)) return true;

  const lines = [...previous.split('\n').slice(-1), ...message.split('\n')];
  for (let i = 1; i < lines.length; i++) {
    if (isDivider(lines[i - 1]) && START_TITLES.includes(lines[i].trim())) return true;
  }
  return false;
}

// Every death line opens with the victim, whatever killed them: "Notch was
// killed by Herobrine. FINAL KILL!", "Notch fell into the void. FINAL KILL!".
const FINAL_KILL_PATTERN = /^([A-Za-z0-9_]{1,16}) .*FINAL KILL!/;

/** The victim of a final kill, or null when the line is not one. */
export function parseFinalKill(line: string): string | null {
  const match = FINAL_KILL_PATTERN.exec(line.trim());
  return match ? match[1] : null;
}

// "TEAM ELIMINATED > Pink Team has been eliminated!"
const TEAM_ELIMINATED_PATTERN = /TEAM ELIMINATED > (.+?) Team has been eliminated!/;

/** The team named by an elimination banner, or null when the line is not one. */
export function parseTeamEliminated(line: string): string | null {
  const match = TEAM_ELIMINATED_PATTERN.exec(line.trim());
  return match ? match[1].trim() : null;
}

const JOIN_PATTERN = /^([A-Za-z0-9_]{1,16}) has joined \(\d+\/\d+\)!$/;

/** A pre-game lobby join line, which is how we know we are queued rather than playing. */
export function parseLobbyJoin(line: string): string | null {
  const match = JOIN_PATTERN.exec(line.trim());
  return match ? match[1] : null;
}

// The main-lobby welcome banner: "[MVP+] Notch joined the lobby!", which
// higher ranks dress up as ">>> [MVP++] Notch joined the lobby! <<<". Anchored
// end to end so that a player simply typing the sentence in chat — where the
// name is followed by ':' or sits behind a "Party >" prefix — cannot pass for
// the banner.
const MAIN_LOBBY_PATTERN = /^[>\s]*(?:\[[^\]]+\]\s*)*([A-Za-z0-9_]{1,16}) joined the lobby!\s*[<\s]*$/;

/**
 * The player named by a main-lobby join banner, or null when the line is not
 * one. Caller compares against its own name: everyone else's banner only says
 * somebody walked into the lobby we are already standing in.
 */
export function parseMainLobbyJoin(line: string): string | null {
  const match = MAIN_LOBBY_PATTERN.exec(line.trim());
  return match ? match[1] : null;
}

/**
 * The end-of-game banner. Deliberately narrow: mid-game bed breaks print
 * "BED DESTRUCTION >", which must not be mistaken for the end of the game.
 */
export function isGameEnd(message: string): boolean {
  if (/^\s*1st Killer/m.test(message) || message.includes('Winner!')) return true;

  // The reward banner is a divider followed by its title, like the start one.
  const lines = message.split('\n');
  return lines.some((line, i) => i > 0 && isDivider(lines[i - 1]) && line.trim() === 'Reward Summary');
}
