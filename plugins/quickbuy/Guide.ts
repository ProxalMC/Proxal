import { toLegacyText } from '../../src/sdk';
import { keyOf, labelOf } from './Layout';
import type { Layout } from './Layout';

type Tag = { type: string; value: unknown };
type Compound = { type: 'compound'; name?: string; value: Record<string, Tag> };
export interface Item { blockId: number; itemCount?: number; itemDamage?: number; nbtData?: Compound }
type Data = Record<string, unknown>;

/** What the player sees in a slot instead of what is there. `glow` keeps the item's own look. */
interface Mark { text: string; glow?: boolean }

/** The 21 slots in "Edit Quick Buy". */
const QUICK_BUY = [10, 19, 28].flatMap(first => Array.from({ length: 7 }, (_, i) => first + i));
const CATEGORIES = Array.from({ length: 8 }, (_, i) => 10 + i);
const HOTBAR = Array.from({ length: 9 }, (_, i) => 27 + i);
const ROW = 9;

const EMERALD_BLOCK = 133;
const STAINED_GLASS_PANE = 160;
/** Tells an item of ours from one of the server's. */
const OURS = 'proxal';

const isThere = (item: Item | undefined): item is Item => item !== undefined && item.blockId > 0;

function nameOf(item: Item | undefined): string {
  const display = item?.nbtData?.value['display'] as Compound | undefined;
  return String(display?.value['Name']?.value ?? '').replace(/§./g, '').trim();
}

interface Window {
  id: number;
  kind: 'menu' | 'settings' | 'edit' | 'add' | 'hotbar';
  /** How many of the slots are the menu's, and not the player's inventory. */
  size: number;
  /** As the server sent them. */
  items: Item[];
  marks: Map<number, Mark>;
}

/**
 * Leads the player through the menus of the BedWars lobby until their Quick Buy and
 * hotbar are those of a layout. It only changes what they see: every click is their
 * own, and reaches the server as if nothing had been changed.
 */
export class Guide {
  private window: Window | null = null;
  /** The Quick Buy slot the player is filling, while they pick an item for it. */
  private filling: number | null = null;
  private found = false;
  private quickBuyDone: boolean;
  private hotbarDone: boolean;
  /** What the menus do not have. */
  private missing = new Set<string>();
  private originals = new Map<number, Item>();
  private lastId = 0;

  constructor(
    private layout: Layout,
    private send: (name: string, data: Data) => void,
    private say: (text: string) => void,
  ) {
    this.quickBuyDone = !layout.quickBuy;
    this.hotbarDone = !layout.hotbar;
  }

  get done(): boolean {
    return this.quickBuyDone && this.hotbarDone;
  }

  onOpen(data: Data): void {
    const title = toLegacyText(String(data['windowTitle'])).replace(/§./g, '').trim();
    this.onClose();
    const kind = title === 'Bed Wars Menu' ? 'menu'
      : title === 'Bed Wars Settings' ? 'settings'
        : title === 'Edit Quick Buy' ? 'edit'
          : title === 'Hotbar Manager' ? 'hotbar'
            // In a game there is a window of that name as well, which asks for a slot instead of an item.
            : title.startsWith('Adding to Quick Buy') && this.filling !== null ? 'add' : null;
    if (kind !== 'add') {
      this.filling = null;
      this.found = false;
    }
    if (kind) this.window = { id: Number(data['windowId']), kind, size: Number(data['slotCount']), items: [], marks: new Map() };
  }

  /** The window is gone, whoever closed it. */
  onClose(): void {
    const { window } = this;
    this.window = null;
    if (window?.kind !== 'add' || this.found) return;
    const wanted = this.wanted();
    // Seen to the last page without it. Asking for it again would never end.
    if (wanted && this.isLoaded(window) && this.nextPageOf(window) === null) this.skip(wanted);
  }

  onItems(data: Data): void {
    const { window } = this;
    if (!window || data['windowId'] !== window.id) return;
    window.items = [...data['items'] as Item[]];
    window.marks = this.marksFor(window);
    data['items'] = window.items.map((item, slot) => this.paint(item, window.marks.get(slot)));
  }

  onSlot(data: Data): void {
    const { window } = this;
    const changed = data['slot'] as number;
    if (!window || data['windowId'] !== window.id || changed < 0) return;
    window.items[changed] = data['item'] as Item;
    const marks = this.repaint(window, changed);
    data['item'] = this.paint(window.items[changed]!, marks.get(changed));
  }

  /** The client says what it thinks it clicked on. The server has to hear of its own item. */
  onClick(data: Data): void {
    const { window } = this;
    if (window?.kind === 'edit' && data['windowId'] === window.id) {
      const index = QUICK_BUY.indexOf(data['slot'] as number);
      this.filling = index < 0 ? null : index;
    }
    const id = (data['item'] as Item | undefined)?.nbtData?.value[OURS]?.value;
    const original = this.originals.get(id as number);
    if (original) data['item'] = original;
  }

  /** Puts everything back to what the server sent. */
  stop(): void {
    this.quickBuyDone = this.hotbarDone = true;
    if (this.window) this.repaint(this.window);
  }

  /** Sends the slots that look different now, but for one that is on its way already. */
  private repaint(window: Window, except?: number): Map<number, Mark> {
    const before = window.marks;
    window.marks = this.marksFor(window);
    for (const slot of new Set([...before.keys(), ...window.marks.keys()])) {
      if (slot === except || before.get(slot)?.text === window.marks.get(slot)?.text) continue;
      this.send('set_slot', { windowId: window.id, slot, item: this.paint(window.items[slot] ?? { blockId: -1 }, window.marks.get(slot)) });
    }
    return window.marks;
  }

  private paint(item: Item, mark: Mark | undefined): Item {
    if (!mark) return item;
    const id = ++this.lastId;
    this.originals.set(id, item);
    const nbt = mark.glow ? item.nbtData?.value : undefined;
    const display = (nbt?.['display'] as Compound | undefined)?.value;
    return {
      blockId: mark.glow ? item.blockId : EMERALD_BLOCK,
      itemCount: 1,
      itemDamage: mark.glow ? item.itemDamage ?? 0 : 0,
      nbtData: {
        type: 'compound', name: '',
        value: {
          ...nbt,
          display: { type: 'compound', value: { ...display, Name: { type: 'string', value: `§a§l${mark.text}` } } },
          ench: { type: 'list', value: { type: 'compound', value: [] } },
          [OURS]: { type: 'int', value: id },
        },
      },
    };
  }

  /* ------------------------------------------------- what to click on next */

  private marksFor(window: Window): Map<number, Mark> {
    if (this.done) return new Map();
    const click = (name: string): Map<number, Mark> => {
      const slot = this.slotOf(window, name);
      return new Map(slot === null ? [] : [[slot, { text: `Click: ${name}` }]]);
    };
    switch (window.kind) {
      case 'menu': return click('Game Settings');
      case 'settings': return click(this.quickBuyDone ? 'Hotbar Manager' : 'Edit Quick Buy');
      case 'edit': return this.marksInQuickBuy(window);
      case 'add': return this.marksInPicker(window);
      case 'hotbar': return this.marksInHotbar(window);
    }
  }

  private marksInQuickBuy({ items }: Window): Map<number, Mark> {
    // Empty ones are red panes, so none is really empty once all of them have arrived.
    if (this.quickBuyDone || !QUICK_BUY.every(slot => isThere(items[slot]))) return new Map();
    const next = QUICK_BUY.findIndex((slot, i) => {
      const id = this.layout.quickBuy![i];
      return id && !this.missing.has(id) && keyOf(nameOf(items[slot])) !== keyOf(id);
    });
    if (next >= 0) return new Map([[QUICK_BUY[next]!, { text: `Click: ${labelOf(this.layout.quickBuy![next]!)} goes here` }]]);

    this.quickBuyDone = true;
    const extra = QUICK_BUY.filter((slot, i) => !this.layout.quickBuy![i] && items[slot]!.blockId !== STAINED_GLASS_PANE).length;
    this.say(`§aYour Quick Buy is that of ${this.layout.player} now.${extra ? ` §7They leave ${extra} of your slots empty, which stay as they are.` : ''}`);
    this.sayWhatIsNext('Hotbar Manager', this.hotbarDone);
    return new Map();
  }

  private marksInPicker(window: Window): Map<number, Mark> {
    const wanted = this.wanted();
    if (!wanted) return new Map();
    const slot = this.slotOf(window, wanted) ?? this.nextPageOf(window);
    if (slot === null) return new Map();
    const isIt = keyOf(nameOf(window.items[slot])) === keyOf(wanted);
    if (isIt) this.found = true;
    return new Map([[slot, { text: `Click: ${isIt ? labelOf(wanted) : 'Next Page'}` }]]);
  }

  private marksInHotbar(window: Window): Map<number, Mark> {
    const { items } = window;
    if (this.hotbarDone || !CATEGORIES.every(slot => isThere(items[slot])) || !HOTBAR.every(slot => items[slot])) return new Map();
    for (const [i, slot] of HOTBAR.entries()) {
      const id = this.layout.hotbar![i]!;
      const has = isThere(items[slot]) && items[slot]!.blockId !== STAINED_GLASS_PANE;
      if (id ? keyOf(nameOf(items[slot])) === keyOf(id) : !has) continue;
      if (!id) return new Map([[slot - ROW, { text: 'Click the slot below to empty it' }]]);
      if (this.missing.has(id)) continue;
      const source = CATEGORIES.find(category => keyOf(nameOf(items[category])) === keyOf(id));
      if (source === undefined) {
        this.skip(id);
        continue;
      }
      return new Map([
        [source, { text: `1. Click: ${labelOf(id)}`, glow: true }],
        [slot - ROW, { text: `2. Put ${labelOf(id)} in the slot below` }],
      ]);
    }
    this.hotbarDone = true;
    this.say(`§aYour hotbar is that of ${this.layout.player} now.`);
    this.sayWhatIsNext('Edit Quick Buy', this.quickBuyDone);
    return new Map();
  }

  private sayWhatIsNext(menu: string, isDone: boolean): void {
    this.say(isDone ? '§7That was all of it.' : `§7Go back and open §f${menu}§7 for the rest.`);
  }

  private wanted(): string | null {
    return this.filling === null ? null : this.layout.quickBuy?.[this.filling] ?? null;
  }

  /** The id goes along as it is: a name that Hypixel changed can only be told from that. */
  private skip(id: string): void {
    this.missing.add(id);
    this.say(`§e${labelOf(id)} is not in this menu, so its slot stays as it is. §8(${id})`);
  }

  private isLoaded({ items, size }: Window): boolean {
    return items.slice(0, size).some(isThere);
  }

  /** It may have the number of the page behind it. */
  private nextPageOf({ items, size }: Window): number | null {
    const slot = items.slice(0, size).findIndex(item => isThere(item) && keyOf(nameOf(item)).startsWith('nextpage'));
    return slot < 0 ? null : slot;
  }

  private slotOf({ items, size }: Window, name: string): number | null {
    const slot = items.slice(0, size).findIndex(item => isThere(item) && keyOf(nameOf(item)) === keyOf(name));
    return slot < 0 ? null : slot;
  }
}
