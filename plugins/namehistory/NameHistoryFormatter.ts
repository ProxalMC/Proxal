import type { NameHistoryEntry } from './types';

const RULE = '§d§l§m------------------------------';

/**
 * Oldest name gets its own header line, the rest are numbered under it —
 * the layout the standalone plugin used, so the output stays familiar.
 */
export function formatHistory(
  username: string,
  entries: NameHistoryEntry[],
  amount: number,
): string[] {
  const shown = entries.slice(0, Math.max(1, amount));
  const [original, ...rest] = shown;

  const lines = [
    RULE,
    `§e§lOriginal Name:§6 ${original.name}`,
  ];

  if (rest.length === 0) {
    lines.push(`§7${username} has never changed name.`);
  } else {
    lines.push('§7');
    rest.forEach((entry, index) => {
      const when = entry.changedToAt ? ` §7(${entry.changedToAt})` : '';
      lines.push(`§b${index + 1}. §e${entry.name}${when}`);
    });
    const hidden = entries.length - shown.length;
    if (hidden > 0) {
      lines.push(`§8…and ${hidden} more — §7/proxal nh amount ${entries.length}§8 to see them all.`);
    }
  }

  lines.push(RULE);
  return lines;
}
