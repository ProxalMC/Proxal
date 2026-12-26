import type { PacketEvent, Plugin, PluginApi } from '../../src/plugin/api';
import type { ChatComponent } from '../../src/sdk';
import { extractText, stripColor } from '../_lib/ChatParser';

const PREFIX = '§c[TNT]§r';

/* ------------------------------------------------------------------- game */

/**
 * Whether the sidebar the client is showing belongs to TNT Tag.
 *
 * This is the gate that keeps the plugin quiet everywhere else. A TNT block on
 * a head means "tagged" here and means nothing at all in BedWars or a lobby,
 * so without the gate a decorative armour stand would start a countdown.
 * Hypixel writes the game's name into the sidebar header of every game it
 * runs, which makes the header the one signal that is both always present and
 * never ambiguous.
 */
export function isTntTagSidebar(title: string | undefined): boolean {
  if (!title) return false;
  const clean = stripColor(title).toUpperCase().replace(/\s+/g, '');
  return clean.includes('TNTTAG');
}

/* ------------------------------------------------------------------ timer */

// "1:05", "01:05" — minutes and seconds, the shape every Hypixel timer row
// uses. Anchored on a non-digit so a map name like "Mineshaft 12:00" cannot
// contribute half of its number.
const CLOCK = /(?:^|[^\d:])(\d{1,2}):([0-5]\d)(?!\d)/;
// "explodes in 7 seconds", "7s left", "in 7 sec".
const SECONDS = /(\d{1,3})\s*(?:s\b|sec\b|secs\b|second|seconds)/i;
// A bare number on an otherwise wordless countdown row: "Time: 7".
const BARE = /(?:^|[^\d])(\d{1,3})(?!\d)/;

/** The words that mark a line as being about the fuse rather than the round. */
const FUSE_WORDS = /tnt|fuse|explo|detona|z[üu]nd|tag/i;
/** The words that mark a line as a timer of some kind. */
const TIMER_WORDS = /time|timer|left|remain|verbleib|zeit|next/i;

/**
 * The seconds a line of text is counting down to, or null if it is not
 * counting anything.
 *
 * Three shapes are read, in the order they are trusted: a clock, a spelled-out
 * seconds count, and — only when the line already named a timer — a bare
 * number. The bare form is last because on its own it matches a kill count.
 */
export function parseSeconds(text: string): number | null {
  const clean = stripColor(text);

  const clock = CLOCK.exec(clean);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);

  const seconds = SECONDS.exec(clean);
  if (seconds) return Number(seconds[1]);

  if (!TIMER_WORDS.test(clean) && !FUSE_WORDS.test(clean)) return null;
  const bare = BARE.exec(clean);
  return bare ? Number(bare[1]) : null;
}

/**
 * The fuse a sidebar is showing, or null while it shows none.
 *
 * Rows that name the TNT win over rows that only say "Time": a TNT Tag
 * sidebar carries both the fuse and the round clock, and picking the round
 * clock would put a five-minute number on screen where a seven-second one
 * belongs.
 */
export function fuseFromSidebar(lines: string[]): number | null {
  let fallback: number | null = null;

  for (const raw of lines) {
    const line = stripColor(raw);
    const seconds = parseSeconds(line);
    if (seconds === null) continue;

    if (FUSE_WORDS.test(line)) return seconds;
    if (fallback === null && TIMER_WORDS.test(line)) fallback = seconds;
  }
  return fallback;
}

/** How a countdown is coloured, by how much of it is left. */
export function fuseColor(seconds: number): string {
  if (seconds <= 3) return '§4';
  if (seconds <= 5) return '§c';
  if (seconds <= 10) return '§e';
  return '§a';
}

/** A countdown as the title draws it: whole seconds under a minute, else m:ss. */
export function formatFuse(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  if (whole < 60) return String(whole);
  const mins = Math.floor(whole / 60);
  return `${mins}:${String(whole % 60).padStart(2, '0')}`;
}

/* -------------------------------------------------------------------- tnt */

/** The TNT block, which is both the helmet Hypixel hands out and the hotbar item. */
export const TNT_ID = 46;
/** Armour slots in `entity_equipment` count up from the boots; 4 is the head. */
export const HELMET_SLOT = 4;
/** The head slot of our own inventory window. */
export const OWN_HELMET_SLOT = 5;

/** Whether an item stack, however the decoder spelled an empty one, is TNT. */
export function isTnt(item: { blockId?: number } | null | undefined): boolean {
  return !!item && item.blockId === TNT_ID;
}

/**
 * Whether a chat line says the local player has just been tagged.
 *
 * Only used to light the title up early — the helmet packet says the same
 * thing a tick later, so a missed line costs nothing but that tick.
 */
export function taggedSelf(line: string): boolean {
  return /(you (?:are|were|have been) (?:now )?(?:it|tagged)|you'?re it)/i.test(line);
}

/* ---------------------------------------------------------------- display */

/** Where the countdown is drawn. Any combination may run at once. */
export type Display = 'title' | 'actionbar' | 'bossbar';

const DISPLAYS: readonly Display[] = ['title', 'actionbar', 'bossbar'];

/**
 * The display list a command argument asks for, or null if it names something
 * that is not a display. `off` is a valid answer: an empty list draws nothing.
 */
export function parseDisplays(value: string | undefined): Display[] | null {
  if (!value) return null;
  if (value === 'off' || value === 'none') return [];
  if (value === 'all') return [...DISPLAYS];

  const out: Display[] = [];
  for (const part of value.toLowerCase().split(/[,+ ]+/)) {
    if (!part) continue;
    const name = part === 'boss' ? 'bossbar' : part === 'action' ? 'actionbar' : part;
    if (!DISPLAYS.includes(name as Display)) return null;
    if (!out.includes(name as Display)) out.push(name as Display);
  }
  return out.length ? out : null;
}

/**
 * The one-line form of the countdown, for the bars.
 *
 * The title has the whole screen and can say the number alone; a bar is a
 * single line among other text, so it carries its own label — and, when
 * someone else is holding the TNT, their name, which is the thing you actually
 * want to read there.
 */
export function barText(seconds: number, mine: boolean, carriers: string): string {
  const clock = `${fuseColor(seconds)}§l${formatFuse(seconds)}§r`;
  if (mine) return `§c§lTNT §r${clock} §7— §cyou are it`;
  return carriers ? `§cTNT §r${clock} §7— ${carriers}` : `§cTNT §r${clock}`;
}

/**
 * How full the boss bar sits, as a fraction of the longest fuse seen this
 * round.
 *
 * Measuring against that rather than a fixed number keeps the bar honest on
 * every game mode Hypixel runs, where the fuse is not always the same length —
 * and a bar that starts full and empties is the whole point of using one.
 */
export function bossFraction(left: number, max: number): number {
  if (max <= 0) return 0;
  return Math.max(0, Math.min(1, left / max));
}

/* ----------------------------------------------------------------- plugin */

export interface Settings {
  /** Which of the three displays are drawn. */
  display: Record<Display, boolean>;
  /** 'tagged' shows the title only while we hold the TNT; 'always' never hides it. */
  mode: 'tagged' | 'always';
  /**
   * Whether the players holding the TNT are named on the displays.
   *
   * Their names are the one part of the readout that is about somebody else,
   * and in a full lobby it is a row of names next to the number — worth having
   * when you are chasing whoever is it, noise when you only want the fuse.
   */
  showCarriers: boolean;
  /** Beep once per second over the last few seconds. */
  sound: boolean;
  /** Seconds at which the beeping starts. */
  soundFrom: number;
  /**
   * The fuse to assume when nothing on screen is counting.
   *
   * Hypixel does not always put the fuse where the proxy can read it, and a
   * countdown that never appears is worse than one that starts from a guess —
   * so being handed the TNT with no readable timer starts this many seconds.
   * Set it to 0 to show nothing instead of guessing.
   */
  fallbackFuse: number;
}

/** The `/proxal tnttag <key> <value>` names, and the setting each one sets. */
const TOGGLES: Record<string, 'sound' | 'showCarriers'> = {
  sound: 'sound',
  players: 'showCarriers',
};

/** How often the title is redrawn, in milliseconds. */
const TICK_MS = 100;
/**
 * How long each title stays up.
 *
 * Longer than a tick so a dropped redraw does not blink the screen, short
 * enough that the last number clears on its own once the round ends.
 */
const TITLE_STAY_TICKS = 20;

/**
 * The fake entity the boss bar hangs off.
 *
 * A 1.8 client draws the bar for whichever boss mob it is currently rendering,
 * so the bar is a dragon that only this client is ever told about: invisible,
 * nameless in the world, and sat on top of the player so it is always inside
 * the view frustum and always drawn. The id is far above anything a server
 * hands out, so it cannot collide with a real entity.
 */
const BOSS_ENTITY_ID = 1_000_000_017;
/** Ender dragon — the 1.8 boss mob with the widest hitbox, so it never culls. */
const BOSS_TYPE = 63;
/** A dragon's maximum health, which is what a full bar means. */
const BOSS_MAX_HEALTH = 200;
/** Metadata indices on a 1.8 living entity. */
const META_FLAGS = 0;
const META_NAME = 2;
const META_SHOW_NAME = 3;
const META_HEALTH = 6;
/** The shared-flags bit that makes an entity invisible. */
const FLAG_INVISIBLE = 0x20;

/* ------------------------------------------------------------------- menu */

/** The settings a click can change, and the button it is driven by. */
type BoolField =
  | 'sound'
  | 'showCarriers'
  | 'display.title'
  | 'display.actionbar'
  | 'display.bossbar';
type NumField = 'soundFrom' | 'fallbackFuse';

const BOOL_FIELDS: readonly BoolField[] = [
  'sound',
  'showCarriers',
  'display.title',
  'display.actionbar',
  'display.bossbar',
];

/**
 * Preset rungs each number steps through.
 *
 * A stepper that walked one second at a time would need twenty clicks to cross
 * a useful range, so the rungs are the values somebody would actually pick.
 */
const LADDERS: Record<NumField, number[]> = {
  soundFrom: [0, 3, 5, 8, 10, 15, 20, 30],
  fallbackFuse: [0, 10, 15, 20, 30, 45, 60],
};

function cmd(value: string): { action: string; value: string } {
  return { action: 'run_command', value };
}

function hover(value: string): { action: string; value: string } {
  return { action: 'show_text', value };
}

/** The column every button starts in, wide enough for the longest label. */
const LABEL_WIDTH = 16;

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

function setCmd(field: string, dir: string): { action: string; value: string } {
  return cmd(`/proxal tnttag set ${field} ${dir}`);
}

function toggleRow(label: string, value: boolean, field: BoolField, help: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, LABEL_WIDTH)}` },
    {
      text: `§f[${value ? '§aON§f' : '§cOFF§f'}]`,
      clickEvent: setCmd(field, 'toggle'),
      hoverEvent: hover(`§eClick to turn ${value ? '§coff' : '§aon'}§r\n§7${help}`),
    },
  ];
}

function stepper(label: string, display: string, field: NumField, help: string): ChatComponent[] {
  return [
    { text: `\n§7${pad(label, LABEL_WIDTH)}` },
    { text: '§c[-]', clickEvent: setCmd(field, 'down'), hoverEvent: hover(`§cLower ${label}\n§7${help}`) },
    { text: ` §f${pad(display, 6)}` },
    { text: '§a[+]', clickEvent: setCmd(field, 'up'), hoverEvent: hover(`§aRaise ${label}\n§7${help}`) },
  ];
}

/** Two mutually exclusive buttons: the live one is lit, the other one clicks. */
function choiceRow(
  label: string,
  options: readonly { value: string; text: string; help: string }[],
  current: string,
): ChatComponent[] {
  const out: ChatComponent[] = [{ text: `\n§7${pad(label, LABEL_WIDTH)}` }];
  for (const option of options) {
    if (option.value === current) {
      out.push({ text: `§a§l[${option.text}]§r `, hoverEvent: hover(`§aActive\n§7${option.help}`) });
    } else {
      out.push({
        text: `§8[§7${option.text}§8]§r `,
        clickEvent: cmd(`/proxal tnttag mode ${option.value}`),
        hoverEvent: hover(`§eSwitch to ${option.text}\n§7${option.help}`),
      });
    }
  }
  return out;
}

/** What the menu prints about the round it is looking at. */
export interface MenuStatus {
  inGame: boolean;
  fuse: number | null;
}

const MODE_OPTIONS = [
  { value: 'tagged', text: 'Tagged', help: 'Only while you are holding the TNT.' },
  { value: 'always', text: 'Always', help: 'Whole round, whoever is it.' },
] as const;

/**
 * The whole config as one clickable block.
 *
 * Every setting is a button: nothing here has to be typed, and no row asks the
 * reader to remember a key name. Kept pure so a test can read the buttons.
 */
export function renderMenu(settings: Settings, status: MenuStatus): ChatComponent[] {
  const out: ChatComponent[] = [
    { text: '§8§m                §r §c§lTNT Tag §8§m                §r' },
  ];

  out.push(
    { text: `\n§7${pad('Enabled', LABEL_WIDTH)}` },
    { text: '§f[§aON§f]', clickEvent: cmd('/proxal tnttag off'), hoverEvent: hover('§eClick to turn §coff§r\n§7The whole plugin. Off draws nothing at all.') },
  );

  out.push(...choiceRow('Show for', MODE_OPTIONS, settings.mode));
  out.push(...toggleRow('Tagged players', settings.showCarriers, 'showCarriers',
    'Names whoever is holding the TNT next to the fuse.'));

  out.push({ text: '\n' });
  out.push({ text: '\n§8Displays §7— several at once is fine.' });
  out.push(...toggleRow('  Title', settings.display.title, 'display.title', 'Big number in the middle of the screen.'));
  out.push(...toggleRow('  Action bar', settings.display.actionbar, 'display.actionbar', 'One line above the hotbar.'));
  out.push(...toggleRow('  Boss bar', settings.display.bossbar, 'display.bossbar', 'Bar at the top that empties as the fuse burns.'));
  if (!DISPLAYS.some(display => settings.display[display])) {
    out.push({ text: '\n§8  §cAll three are off §8— the fuse is not drawn anywhere.' });
  }

  out.push({ text: '\n' });
  out.push(...toggleRow('Sound', settings.sound, 'sound', 'One beep per second near the end, rising in pitch.'));
  out.push(...stepper('  Beep from', `${settings.soundFrom}s`, 'soundFrom', 'Seconds left when the beeping starts.'));

  out.push({ text: '\n' });
  out.push(...stepper('Fallback fuse', settings.fallbackFuse === 0 ? 'off' : `${settings.fallbackFuse}s`, 'fallbackFuse',
    'Assumed when nothing on screen counts. 0 shows nothing instead of guessing.'));

  out.push({ text: '\n' });
  out.push({ text: `\n§8In game: ${status.inGame ? '§ayes' : '§7no'}§8   Fuse: §7${status.fuse === null ? '—' : formatFuse(status.fuse)}` });
  out.push({ text: '\n' });
  out.push({
    text: '§8[§bRefresh§8]§r ',
    clickEvent: cmd('/proxal tnttag config'),
    hoverEvent: hover('§7Redraw this menu with the live values'),
  });
  out.push({
    text: '§8[§cDefaults§8]',
    clickEvent: cmd('/proxal tnttag reset'),
    hoverEvent: hover('§cPut every setting back the way it shipped'),
  });

  return out;
}

/** Applies one button press. Returns false for a field no button owns. */
export function applyStep(settings: Settings, field: string, dir: 'up' | 'down' | 'toggle'): boolean {
  if (BOOL_FIELDS.includes(field as BoolField)) {
    if (dir !== 'toggle') return false;
    if (field === 'sound' || field === 'showCarriers') {
      settings[field] = !settings[field];
      return true;
    }
    const display = field.slice('display.'.length) as Display;
    settings.display[display] = !settings.display[display];
    return true;
  }

  const ladder = LADDERS[field as NumField];
  if (!ladder || dir === 'toggle') return false;
  settings[field as NumField] = stepLadder(ladder, settings[field as NumField], dir);
  return true;
}

function stepLadder(ladder: number[], current: number, dir: 'up' | 'down'): number {
  const index = ladder.indexOf(current);
  if (index !== -1) {
    const next = dir === 'up' ? index + 1 : index - 1;
    return ladder[Math.min(ladder.length - 1, Math.max(0, next))];
  }
  // A value set by hand off the ladder: step to the neighbouring rung.
  if (dir === 'up') return ladder.find(v => v > current) ?? ladder[ladder.length - 1];
  return [...ladder].reverse().find(v => v < current) ?? ladder[0];
}

/* ----------------------------------------------------------------- plugin */

/** What the menu's Defaults resets to: the same as in config.schema.json. */
export function defaultSettings(): Settings {
  return {
    display: { title: true, actionbar: false, bossbar: false },
    mode: 'tagged',
    showCarriers: true,
    sound: true,
    soundFrom: 5,
    fallbackFuse: 30,
  };
}

export default class TntTag implements Plugin<Settings> {
  private api!: PluginApi<Settings>;

  private get settings(): Settings {
    return this.api.config.values;
  }

  /** Seconds left at `fuseAt`, counted down locally between server updates. */
  private fuse: number | null = null;
  private fuseAt = 0;

  /** Entity ids currently wearing a TNT helmet. */
  private tagged = new Set<number>();
  /** Whether the TNT is ours, by helmet or hotbar. */
  private selfTagged = false;

  /** Whether the sidebar said TNT Tag the last time we looked. */
  private inGame = false;
  /** The last whole second a beep was played for, so each one beeps once. */
  private lastBeep = -1;
  /** Whether a title is on screen, so it is cleared exactly once. */
  private showing = false;
  /** Whether the action bar currently holds our line. */
  private showingActionbar = false;
  /** Whether the fake boss entity has been spawned on the client. */
  private bossUp = false;
  /** The longest fuse seen this round, which is what a full boss bar means. */
  private fuseMax = 0;

  onEnable(api: PluginApi<Settings>): void {
    this.api = api;
    // A new world means a new server: every entity id we hold is from the old one.
    api.packets.on('s2c', 'login', this.onLogin);
    api.packets.on('s2c', 'respawn', this.onLogin);

    api.packets.on('s2c', 'chat', this.onChat);
    api.packets.on('s2c', 'entity_equipment', this.onEquipment);
    api.packets.on('s2c', 'entity_destroy', this.onDestroy);

    api.timers.every(TICK_MS, this.tick);
    api.commands.on('tnttag', this.command);
  }

  onDisable(): void {
    // The screen goes back to exactly how the server drew it.
    this.clearAll();
    this.reset();
    this.inGame = false;
  }

  /* ------------------------------------------------------------- lifecycle */

  private onLogin = (): void => {
    this.reset();
    this.inGame = false;
    // The client dropped the dragon along with its world.
    this.bossUp = false;
  };

  private reset(): void {
    this.fuse = null;
    this.fuseAt = 0;
    this.tagged.clear();
    this.selfTagged = false;
    this.lastBeep = -1;
    this.fuseMax = 0;
  }

  /**
   * Follows the sidebar in and out of TNT Tag.
   *
   * Leaving the game is what clears the countdown, rather than a chat line
   * about being sent elsewhere: the sidebar changes on every exit there is —
   * the round ending, a `/hub`, being moved to another server — and it cannot
   * be missed the way a single message can.
   */
  private syncGame(): boolean {
    const title = this.api.state.objectives.get(this.api.state.sidebarObjective)?.displayName;
    const now = isTntTagSidebar(title);
    if (now === this.inGame) return now;

    this.inGame = now;
    if (!now) {
      this.reset();
      this.clearAll();
    }
    return now;
  }

  /* ------------------------------------------------------------------ chat */

  private onChat = (event: PacketEvent): void => {
    if (!this.syncGame()) return;

    const line = extractText(event.data['message'] as string);

    // Position 2 is the action bar, where Hypixel sometimes puts the fuse
    // itself — worth reading, but never worth reading as a tag announcement.
    if ((event.data['position'] as number) === 2) {
      this.readFuse(line, true);
      return;
    }

    if (taggedSelf(line)) {
      this.selfTagged = true;
      this.armFallback();
    }
    this.readFuse(line, false);
  };

  /**
   * Takes the fuse from a line of text, if it holds one.
   *
   * Chat is only trusted when the line talks about the TNT: "Time Left: 4:32"
   * in a round-clock message would otherwise overwrite a seven-second fuse
   * with four and a half minutes. The action bar carries nothing but the
   * current state, so there any countdown is the fuse.
   */
  private readFuse(line: string, trustAny: boolean): void {
    if (!trustAny && !FUSE_WORDS.test(line)) return;
    const seconds = parseSeconds(line);
    if (seconds === null) return;
    this.setFuse(seconds);
  }

  private setFuse(seconds: number): void {
    this.fuse = seconds;
    this.fuseAt = Date.now();
    // A fuse only ever counts down, so a reading higher than the one before it
    // is a new round — and the new full mark for the boss bar.
    if (seconds > this.fuseMax) this.fuseMax = seconds;
  }

  /** Starts the guessed fuse, unless one is already running or guessing is off. */
  private armFallback(): void {
    if (this.settings.fallbackFuse <= 0) return;
    if (this.remaining() !== null) return;
    this.setFuse(this.settings.fallbackFuse);
  }

  /* ------------------------------------------------------------- equipment */

  private onEquipment = (event: PacketEvent): void => {
    if (!this.syncGame()) return;
    if ((event.data['slot'] as number) !== HELMET_SLOT) return;

    const entityId = event.data['entityId'] as number;
    const wearing = isTnt(event.data['item'] as { blockId?: number } | null);

    if (wearing) this.tagged.add(entityId);
    else this.tagged.delete(entityId);

    if (entityId === this.api.state.player.entityId) {
      this.selfTagged = wearing;
      if (wearing) this.armFallback();
    }
  };

  private onDestroy = (event: PacketEvent): void => {
    const ids = event.data['entityIds'];
    if (!Array.isArray(ids)) return;
    for (const id of ids) this.tagged.delete(id as number);
  };

  /* ------------------------------------------------------------------ tick */

  /** Whether the TNT is ours, by helmet packet or by what our head slot holds. */
  private amTagged(): boolean {
    if (isTnt(this.api.state.inventory.slots[OWN_HELMET_SLOT])) {
      // From here on the slot has the say, as nothing announces passing it on.
      this.selfTagged = false;
      return true;
    }
    return this.selfTagged;
  }

  /** Seconds left right now, ticked down from the last reading, or null. */
  private remaining(): number | null {
    if (this.fuse === null) return null;
    const left = this.fuse - (Date.now() - this.fuseAt) / 1000;
    if (left <= 0) {
      this.fuse = null;
      return null;
    }
    return left;
  }

  private tick = (): void => {
    if (!this.syncGame()) return;

    // The sidebar is the steadiest source there is: it is redrawn every second
    // and, unlike chat, it is still there when you join mid-round.
    const fromSidebar = fuseFromSidebar(this.api.sidebar());
    if (fromSidebar !== null) this.setFuse(fromSidebar);

    const left = this.remaining();
    const mine = this.amTagged();

    if (left === null || (this.settings.mode === 'tagged' && !mine)) {
      this.clearAll();
      this.lastBeep = -1;
      return;
    }

    const whole = Math.ceil(left);
    const carriers = this.settings.showCarriers ? this.taggedNames() : '';

    if (this.settings.display.title) this.drawTitle(whole, mine, carriers);
    else this.clearTitle();

    if (this.settings.display.actionbar) this.drawActionbar(whole, mine, carriers);
    else this.clearActionbar();

    if (this.settings.display.bossbar) this.drawBossbar(whole, left, mine, carriers);
    else this.clearBossbar();

    this.beep(whole);
  };

  /** Takes every display back off screen, each one exactly once. */
  private clearAll(): void {
    this.clearTitle();
    this.clearActionbar();
    this.clearBossbar();
  }

  /* ----------------------------------------------------------------- title */

  private drawTitle(seconds: number, mine: boolean, carriers: string): void {
    const title = `${fuseColor(seconds)}§l${formatFuse(seconds)}`;
    const subtitle = mine ? '§c§lYOU HAVE THE TNT' : carriers;

    // Sent raw rather than through `api.ui.title` so the fade times come with it:
    // the default fade would blink a number that is redrawn ten times a second.
    this.api.client.send('title', { action: 2, fadeIn: 0, stay: TITLE_STAY_TICKS, fadeOut: 0 });
    this.api.client.send('title', { action: 0, text: JSON.stringify({ text: title }) });
    this.api.client.send('title', { action: 1, text: JSON.stringify({ text: subtitle }) });
    this.showing = true;
  }

  private clearTitle(): void {
    if (!this.showing) return;
    this.showing = false;
    this.api.client.send('title', { action: 3 });
  }

  /* ------------------------------------------------------------- action bar */

  private drawActionbar(seconds: number, mine: boolean, carriers: string): void {
    this.paintBar(barText(seconds, mine, carriers));
    this.showingActionbar = true;
  }

  /**
   * Blanks the action bar.
   *
   * A line there fades on its own after a couple of seconds, but "on its own"
   * is a couple of seconds of a countdown that has already stopped, so the
   * blank goes out the moment the countdown does.
   */
  private clearActionbar(): void {
    if (!this.showingActionbar) return;
    this.showingActionbar = false;
    this.paintBar('');
  }

  /** Past Proxal's own bar, which is only drawn once a second: too slow for a fuse. */
  private paintBar(text: string): void {
    this.api.client.send('chat', { message: JSON.stringify({ text }), position: 2 });
  }

  /* --------------------------------------------------------------- boss bar */

  /**
   * Draws the countdown as a boss bar.
   *
   * The bar is a dragon nobody else has: it is spawned once, then kept on top
   * of the player and renamed every tick. Keeping it at the player is what
   * makes it reliable — a boss mob is only drawn while the client is rendering
   * it, and one parked at your own feet is never out of view.
   */
  private drawBossbar(seconds: number, left: number, mine: boolean, carriers: string): void {
    const name = barText(seconds, mine, carriers);
    const health = bossFraction(left, this.fuseMax || seconds) * BOSS_MAX_HEALTH;
    const { x, y, z } = this.api.state.player;

    if (!this.bossUp) {
      this.api.client.send('spawn_entity_living', {
        entityId: BOSS_ENTITY_ID,
        type: BOSS_TYPE,
        x: Math.round(x * 32),
        y: Math.round(y * 32),
        z: Math.round(z * 32),
        yaw: 0,
        pitch: 0,
        headPitch: 0,
        // One vector, not three fields: 1.8 cannot write the packet otherwise.
        velocity: { x: 0, y: 0, z: 0 },
        metadata: this.bossMetadata(name, health),
      });
      this.bossUp = true;
      return;
    }

    this.api.client.send('entity_teleport', {
      entityId: BOSS_ENTITY_ID,
      x: Math.round(x * 32),
      y: Math.round(y * 32),
      z: Math.round(z * 32),
      yaw: 0,
      pitch: 0,
      onGround: true,
    });
    this.api.client.send('entity_metadata', {
      entityId: BOSS_ENTITY_ID,
      metadata: this.bossMetadata(name, health),
    });
  }

  private bossMetadata(name: string, health: number): Array<Record<string, unknown>> {
    return [
      // Invisible, so the dragon standing in the player is never seen.
      { key: META_FLAGS, type: 0, value: FLAG_INVISIBLE },
      // The bar reads this; the nametag above the entity is switched off, so
      // the text appears in exactly one place.
      { key: META_NAME, type: 4, value: name },
      { key: META_SHOW_NAME, type: 0, value: 0 },
      { key: META_HEALTH, type: 3, value: health },
    ];
  }

  private clearBossbar(): void {
    if (!this.bossUp) return;
    this.bossUp = false;
    this.api.client.send('entity_destroy', { entityIds: [BOSS_ENTITY_ID] });
  }

  /** Who is carrying the TNT, for the subtitle, or a blank line if nobody is. */
  private taggedNames(): string {
    const names: string[] = [];
    for (const id of this.tagged) {
      const entity = this.api.state.entities.get(id);
      if (entity?.name) names.push(entity.name);
    }
    return names.length ? `§7${names.join('§8, §7')}` : '';
  }

  private beep(seconds: number): void {
    if (!this.settings.sound) return;
    if (seconds > this.settings.soundFrom || seconds === this.lastBeep) return;
    this.lastBeep = seconds;
    // Pitch climbs as the fuse runs out, so the last second is unmistakable.
    this.api.ui.sound('note.pling', 1, 0.5 + (this.settings.soundFrom - seconds) * 0.1);
  }

  /* --------------------------------------------------------------- command */

  private command = (args: string[]): void => {
    const [key, value] = args;
    const say = (message: string): void => this.api.ui.chat(message);
    /** Anything that is on screen was drawn under the old settings. */
    const changed = (): void => {
      this.api.config.save();
      this.clearAll();
    };

    // No argument opens the menu: the settings are all one click away there, so
    // the key names below exist for scripts and habit rather than for reading.
    if (!key || key === 'config' || key === 'menu' || key === 'status') {
      this.sendMenu();
      return;
    }

    // Emitted by the menu's buttons.
    if (key === 'set') {
      const [field, rawDir] = args.slice(1);
      const dir = (rawDir ?? '').toLowerCase();
      if (dir !== 'up' && dir !== 'down' && dir !== 'toggle') {
        say(`${PREFIX} §cUsage: /proxal tnttag set <field> <up|down|toggle>`);
        return;
      }
      if (!applyStep(this.settings, field, dir)) {
        say(`${PREFIX} §cCannot change ${field}.`);
        return;
      }
      changed();
      this.sendMenu();
      return;
    }

    if (key === 'reset') {
      Object.assign(this.settings, defaultSettings());
      changed();
      this.sendMenu();
      return;
    }

    const toggle = TOGGLES[key];
    if (toggle) {
      this.settings[toggle] = value ? value !== 'off' && value !== 'false' : !this.settings[toggle];
      changed();
      say(`${PREFIX} §7${key}: ${this.onOff(this.settings[toggle])}`);
      return;
    }

    if (key === 'display') {
      const displays = parseDisplays(value);
      if (!displays) {
        say(`${PREFIX} §cUsage: /proxal tnttag display <title|actionbar|bossbar|all|off>`);
        say(`${PREFIX} §8Several at once: §7/proxal tnttag display title,bossbar`);
        return;
      }
      for (const display of DISPLAYS) this.settings.display[display] = displays.includes(display);
      changed();
      say(`${PREFIX} §7display: §f${displays.join(', ') || 'off'}`);
      return;
    }

    if (key === 'mode') {
      if (value !== 'tagged' && value !== 'always') {
        say(`${PREFIX} §cUsage: /proxal tnttag mode <tagged|always>`);
        return;
      }
      this.settings.mode = value;
      changed();
      this.sendMenu();
      return;
    }

    if (key === 'soundfrom' || key === 'fuse') {
      const num = Number(value);
      if (!Number.isFinite(num) || num < 0) {
        say(`${PREFIX} §cUsage: /proxal tnttag ${key} <seconds>`);
        return;
      }
      if (key === 'soundfrom') this.settings.soundFrom = Math.floor(num);
      else this.settings.fallbackFuse = Math.floor(num);
      changed();
      say(`${PREFIX} §7${key}: §f${Math.floor(num)}s`);
      return;
    }

    say(`${PREFIX} §7/proxal tnttag §8— §f/proxal tnttag§7 opens the config menu.`);
  };

  private sendMenu(): void {
    this.api.ui.components(renderMenu(this.settings, { inGame: this.inGame, fuse: this.remaining() }));
  }

  private onOff(value: boolean): string {
    return value ? '§aon' : '§coff';
  }
}
