/**
 * Chat components flattened back to the §-codes a 1.8 line is written in.
 *
 * `extractText` in the BedWars parser strips colours on purpose — it exists to
 * match text. This one keeps them, because what it flattens is repainted on the
 * action bar afterwards and would otherwise come back colourless.
 */

const COLOR_CODES: Record<string, string> = {
  black: '0', dark_blue: '1', dark_green: '2', dark_aqua: '3',
  dark_red: '4', dark_purple: '5', gold: '6', gray: '7',
  dark_gray: '8', blue: '9', green: 'a', aqua: 'b',
  red: 'c', light_purple: 'd', yellow: 'e', white: 'f',
  reset: 'r',
};

const STYLE_CODES: Array<[string, string]> = [
  ['bold', 'l'],
  ['strikethrough', 'm'],
  ['underlined', 'n'],
  ['italic', 'o'],
  ['obfuscated', 'k'],
];

interface ChatNode {
  text?: unknown;
  color?: unknown;
  extra?: unknown;
  [key: string]: unknown;
}

/** The §-code run a node's own colour and styles amount to. */
function codesOf(node: ChatNode): string {
  let out = '';
  if (typeof node.color === 'string') {
    const code = COLOR_CODES[node.color];
    // A colour resets every style before it, which is why it goes first.
    if (code) out += `§${code}`;
  }
  for (const [field, code] of STYLE_CODES) {
    // NBT has 1 for true.
    if (node[field] === true || node[field] === 1) out += `§${code}`;
  }
  return out;
}

/** Puts parts in a row so that the codes of one end where the next one starts. */
function join(parts: string[]): string {
  return parts.reduce((out, part) => (part && out.includes('§') && !/^§[0-9a-fr]/i.test(part) ? `${out}§r${part}` : out + part), '');
}

/**
 * `inherited` is re-emitted in front of every child, since the codes a parent
 * carries only reach its children by being written out again.
 */
function walk(node: unknown, inherited: string): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return inherited + node;
  if (Array.isArray(node)) return join(node.map(child => walk(child, inherited)));

  const obj = node as ChatNode;
  const prefix = inherited + codesOf(obj);
  const out = typeof obj.text === 'string' && obj.text !== '' ? [prefix + obj.text] : [];
  // A vanilla server names a sentence of the game's language file and its blanks.
  // The sentence is not known here, so what it is about has to do.
  if (Array.isArray(obj.with)) out.push(obj.with.map(child => walk(child, prefix)).join(' '));
  if (Array.isArray(obj.extra)) out.push(...obj.extra.map(child => walk(child, prefix)));
  return join(out);
}

/** A chat packet's `message` field as one legacy string. Plain text passes through. */
export function toLegacyText(message: string): string {
  let node: unknown;
  try {
    node = JSON.parse(message);
  } catch {
    return message;
  }
  return walk(node, '');
}
