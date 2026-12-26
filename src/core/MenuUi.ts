/** A 1.8 chat component, as far as Proxal uses one. */
export interface ChatComponent {
  text: string;
  clickEvent?: { action: string; value: string };
  hoverEvent?: { action: string; value: string };
}

/** Finds the character that draws an icon such as `beds`, or null to keep the text. */
export type IconLookup = (icon: string) => string | null;

/** Pieces every `/proxal` menu screen is built from: header, tree rows, footer. */

const SPACER_LINES = 20;

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

/** Pads by what is visible, so colour codes in a summary do not eat the column. */
function pad(text: string, width: number): string {
  const visible = text.replace(/§./g, '').length;
  return visible >= width ? text : text + ' '.repeat(width - visible);
}

/** Pushes the previous chat out of view so a screen reads like a page. */
export function spacer(): ChatComponent {
  return { text: '\n'.repeat(SPACER_LINES) };
}

export interface Crumb {
  label: string;
  /** Omitted on the last crumb — you are already there. */
  command?: string;
}

/** `Proxal › BedWars › Ranking`, every crumb but the last clickable. */
export function breadcrumb(crumbs: Crumb[]): ChatComponent[] {
  const out: ChatComponent[] = [{ text: '§8§m      §r ' }];
  crumbs.forEach((crumb, index) => {
    if (index > 0) out.push({ text: ' §8› ' });
    const last = index === crumbs.length - 1;
    if (last || !crumb.command) {
      out.push({ text: `§c§l${crumb.label}` });
    } else {
      out.push({ text: `§7${crumb.label}`, clickEvent: cmd(crumb.command), hoverEvent: hover(`§7Back to ${crumb.label}`) });
    }
  });
  out.push({ text: ' §8§m      §r' });
  return out;
}

/** One branch of a tree: `├ Label   summary  ›`, the whole row opens `command`. `glyph` goes in front. */
export function treeRow(isLast: boolean, label: string, summary: string, command: string, hoverText?: string, glyph?: string | null): ChatComponent[] {
  return [
    { text: `\n§8${isLast ? '└' : '├'} ` },
    {
      text: `${glyph ? `§f${glyph} ` : ''}§e${pad(label, 14)}§7${pad(summary, 22)}§8 ›`,
      clickEvent: cmd(command),
      hoverEvent: hover(hoverText ?? `§7Open ${label}`),
    },
  ];
}

/** `[« Back]  [✕ Close]`; without a back target only Close is shown. */
export function footer(backCommand?: string): ChatComponent[] {
  const out: ChatComponent[] = [{ text: '\n' }, { text: '\n' }];
  if (backCommand) {
    out.push({ text: '§8[« Back]', clickEvent: cmd(backCommand), hoverEvent: hover('§7One level up') });
    out.push({ text: '  ' });
  }
  out.push(closeButton());
  return out;
}

export function closeButton(): ChatComponent {
  return { text: '§c[✕ Close]', clickEvent: cmd('/proxal menu close'), hoverEvent: hover('§7Close the menu and show server chat again') };
}

export function onOff(value: boolean): string {
  return value ? '§aON' : '§cOFF';
}
