/** Ids as Hypixel has them, such as `speed_ii_potion_(45_seconds)`. Null is a slot left empty. */
export interface Layout {
  player: string;
  /** Three rows of seven, or null for a player who never changed theirs. */
  quickBuy: Array<string | null> | null;
  /** The category of each hotbar slot, or null like above. */
  hotbar: Array<string | null> | null;
}

function slots(saved: unknown, length: number): Array<string | null> | null {
  if (typeof saved !== 'string' || !saved) return null;
  const ids = saved.split(',').map(id => id.trim());
  return Array.from({ length }, (_, i) => (ids[i] && ids[i] !== 'null' ? ids[i]! : null));
}

/** From what Hypixel's API says about a player. */
export function parseLayout(player: string, answer: Record<string, unknown> | null): Layout {
  const bedwars = (answer?.['stats'] as Record<string, Record<string, unknown>> | undefined)?.['Bedwars'];
  return { player, quickBuy: slots(bedwars?.['favourites_2'], 21), hotbar: slots(bedwars?.['favorite_slots'], 9) };
}

/** The same for an item's id and for its name in a menu, where `chainmail_boots` is "Permanent Chainmail Armor". */
export function keyOf(name: string): string {
  return name.toLowerCase().replace(/§./g, '').replace(/_/g, ' ')
    .replace(/\((\d+ seconds|efficiency [iv]+)\)/, '')
    .replace(/\bpermanent\b/, '')
    .replace(/\barmor\b/, 'boots')
    .replace(/[^a-z0-9]/g, '');
}

export function labelOf(id: string): string {
  return id.replace(/§./g, '').replace(/__/g, ', ').replace(/_/g, ' ').replace(/(^|[ (-])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase())
    .replace(/\b(Tnt|Ii+|Iv|Vi*)\b/g, word => word.toUpperCase());
}
