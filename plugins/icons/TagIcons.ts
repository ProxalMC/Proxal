/** A character of the player's own for an icon. Without one the icon is off. */
export interface OwnGlyph {
  name: string;
  glyph?: string;
}

/**
 * The codepoints baked into `proxal-icons.zip` by `tools/build-font-page.py`.
 *
 * CJK Extension A, not the Private Use Area: 1.8.9's glyph_sizes.bin gives these
 * byte 0x0F (full 16px cell), while the PUA gets 0x00 and would render ~1.5px
 * wide unless that file were patched too. Not CJK Compatibility Ideographs
 * either — those decompose under NFC, so U+F900 silently becomes U+8C48 as soon
 * as an editor normalises the config.
 *
 * `S` (Urchin's plain sniper tag) deliberately shares its art with `SL`.
 * Lowercase names are Proxal's own icons, so that no code derived from a Seraph
 * tag, which is always uppercase, can hit one.
 */
export const DEFAULT_TAG_ICONS: Readonly<Record<string, string>> = {
  S: '㐀',
  SL: '㐀',
  PS: '㐁',
  BC: '㐂',
  CC: '㐃',
  CCC: '㐄',
  C: '㐅',
  ALT: '㐆',
  RN: '㐇',
  BOT: '㐈',
  A: '㐉',
  '?': '㐊',
  nick: '㐐',
  finals: '㐑',
  wins: '㐒',
  beds: '㐓',
  streak: '㐔',
  blacklist: '㐠',
  anticheat: '㐡',
  party: '㐢',
  spotify: '㐣',
  history: '㐤',
  alias: '㐥',
  system: '㐦',
};

/** Null for a name without an icon, or one that was switched off. */
export function glyphFor(name: string, own: OwnGlyph[] = []): string | null {
  const changed = own.find(entry => entry.name === name);
  return (changed ? changed.glyph : DEFAULT_TAG_ICONS[name]) || null;
}
