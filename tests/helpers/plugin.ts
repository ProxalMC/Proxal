import * as fs from 'fs';
import * as path from 'path';
import { vi } from 'vitest';
import type { CommandContext } from '../../plugins/_lib/command';
import { TabNames } from '../../src/core/TabNames';
import type { ChatComponent } from '../../src/sdk';
import type { Plugin, PluginApi, TabName } from '../../src/plugin/api';
import { parseSchema, withDefaults } from '../../src/plugin/Schema';

export const PLUGINS = path.join(__dirname, '..', '..', 'plugins');

/** The settings a bundled plugin starts with. */
export function defaultsOf<T>(id: string): T {
  const file = path.join(PLUGINS, id, 'config.schema.json');
  return withDefaults(fs.existsSync(file) ? parseSchema(JSON.parse(fs.readFileSync(file, 'utf8'))) : [], {}) as T;
}

/** Types `/proxal` lines at the command of a plugin, and keeps what it answers. */
export function commandRig<T>(id: string, run: (ctx: CommandContext<T>, args: string[]) => unknown) {
  const config = defaultsOf<T>(id);
  const replies: string[] = [];
  const save = vi.fn();
  const ctx: CommandContext<T> = {
    config,
    save,
    sendChat: message => replies.push(message),
    showMenu: components => replies.push(JSON.stringify(components)),
    menuOpen: () => false,
    sendComponents: components => replies.push(JSON.stringify(components)),
    endpoint: () => 'localhost:25565',
  };
  return {
    config,
    save,
    ctx,
    text: () => replies.join('\n'),
    clear: () => { replies.length = 0; },
    type: async (line: string) => { await run(ctx, line.split(/\s+/).slice(2)); },
  };
}

type Data = Record<string, unknown>;

/**
 * Switches a bundled plugin on in front of a host that only keeps what comes out
 * of it. One state of the game, no order between plugins, no checks.
 */
export function hostRig<T, S extends object = object>(id: string, plugin: Plugin<T>, { state = {} as S, getBlock = () => null }: { state?: S; getBlock?: PluginApi['getBlock'] } = {}) {
  const handlers = new Map<string, Array<(event: never) => unknown>>();
  const commands = new Map<string, (args: string[]) => unknown>();
  const stops: Array<() => void> = [];
  const values = defaultsOf<T>(id);
  const rig = {
    state, config: values, save: vi.fn(), switchOff: vi.fn(),
    sent: [] as Array<{ name: string; data: Data }>,
    chat: [] as string[],
    sounds: [] as string[],
    /** Everything with something to click. */
    menus: [] as ChatComponent[][],
    sidebar: [] as string[],
    /** What went to the server, and what the player's typing was turned into. */
    commanded: [] as string[],
    typed: [] as string[],
    actionbar: (): string | null => null,
    /** A packet, as `s2c:chat`. True when the plugin blocked it. */
    fire(key: string, data: Data): boolean {
      let cancelled = false;
      for (const handler of handlers.get(key) ?? []) handler({ data, cancel: () => { cancelled = true; } } as never);
      return cancelled;
    },
    /** Answers a command of the plugin. */
    run: (name: string, ...args: string[]) => commands.get(name)!(args),
    start: () => plugin.onEnable!(api),
    stop: () => {
      plugin.onDisable?.();
      stops.splice(0).forEach(stop => stop());
    },
  };
  const on = (direction: string, name: string, handler: (event: never) => unknown): void => {
    const key = `${direction}:${name}`;
    handlers.set(key, [...handlers.get(key) ?? [], handler]);
  };
  const send = (name: string, data: Data): void => { rig.sent.push({ name, data }); };
  const tab = new TabNames({ bus: { on, off: () => {} } as never, tabList: () => (state as never as { tabList: never }).tabList, sendToClient: send });
  const api = {
    config: { values, save: rig.save },
    switchOff: rig.switchOff,
    state,
    getBlock,
    sidebar: () => rig.sidebar,
    packets: { on },
    events: { on: () => () => {} },
    client: { send },
    server: { joined: true, command: (text: string) => rig.commanded.push(text) > 0 },
    commands: { on: (name: string, answer: (args: string[]) => unknown) => commands.set(name, answer), run: (text: string) => { rig.typed.push(text); } },
    timers: {
      every: (ms: number, run: () => void) => {
        const timer = setInterval(run, ms);
        stops.push(() => clearInterval(timer));
      },
    },
    ui: {
      chat: (text: string | string[]) => { rig.chat.push(...[text].flat()); },
      menu: (components: ChatComponent[]) => { rig.menus.push(components); },
      components: (components: ChatComponent[]) => { rig.menus.push(components); },
      menuEntry: () => {},
      sound: (name: string) => { rig.sounds.push(name); },
      actionbar: (render: () => string | null) => { rig.actionbar = render; },
      tabNames: (render: (username: string) => TabName | null, priority = 0) => {
        tab.add({ owner: id, priority, render });
        stops.push(() => tab.remove(id));
      },
      refreshTab: (username?: string) => tab.refresh(username),
    },
  } as unknown as PluginApi<T>;
  return rig;
}
