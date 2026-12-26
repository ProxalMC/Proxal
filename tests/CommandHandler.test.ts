import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { CommandHandler } from '../src/core/CommandHandler';
import { DEFAULT_CONFIG } from '../src/types/config';

let bus: PacketBus;
let commandHandler: CommandHandler;
let mockProxyCore: { sendToClient: ReturnType<typeof vi.fn>; triggerReauth: ReturnType<typeof vi.fn> };
let mockServerSwitcher: { switchTo: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
let plugins: Record<'findCommand' | 'commands' | 'menuEntries' | 'glyph' | 'setEnabled' | 'list' | 'reload' | 'reloadAll', ReturnType<typeof vi.fn>>;
let mockWsBroadcaster: { enable: ReturnType<typeof vi.fn>; disable: ReturnType<typeof vi.fn> };

beforeEach(() => {
  bus = new PacketBus(false);

  mockProxyCore = { sendToClient: vi.fn(), triggerReauth: vi.fn() };
  mockServerSwitcher = {
    switchTo: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockReturnValue([{ name: 'hypixel', host: 'mc.hypixel.net', port: 25565 }]),
    add: vi.fn(),
    remove: vi.fn(),
  };
  plugins = {
    findCommand: vi.fn().mockReturnValue(null), commands: vi.fn().mockReturnValue([]),
    menuEntries: vi.fn().mockReturnValue([]), glyph: vi.fn().mockReturnValue(null), setEnabled: vi.fn(),
    list: vi.fn().mockReturnValue([{ id: 'example', name: 'Example', status: 'off', enabled: false, reason: null }]),
    reload: vi.fn().mockResolvedValue(undefined), reloadAll: vi.fn().mockResolvedValue(undefined),
  };
  mockWsBroadcaster = {
    enable: vi.fn(),
    disable: vi.fn(),
  };
  const config = { ...DEFAULT_CONFIG, webSocket: { enabled: false, port: 8080 } };
  commandHandler = new CommandHandler(
    config,
    bus,
    mockProxyCore as never,
    mockServerSwitcher as never,
    plugins as never,
    mockWsBroadcaster as never,
    { names: () => [], add: vi.fn(), remove: vi.fn() },
  );
});

async function dispatchChat(message: string) {
  const event = bus.createEvent('c2s', 'chat', { message });
  await bus.dispatch(event);
  return event;
}

describe('tab completion', () => {
  async function tab(text: string) {
    const event = bus.createEvent('c2s', 'tab_complete', { text });
    await bus.dispatch(event);
    const reply = mockProxyCore.sendToClient.mock.calls.find(([name]) => name === 'tab_complete');
    return { reachedServer: !event.cancelled, matches: (reply?.[1] as { matches: string[] } | undefined)?.matches };
  }

  it('answers for /proxal itself instead of asking the server', async () => {
    expect(await tab('/proxal da')).toEqual({ reachedServer: false, matches: ['dashboard'] });
  });

  it('completes player names behind a subcommand', async () => {
    Object.assign(mockProxyCore, { getPlayerNames: () => ['Notch', 'jeb_'] });
    expect(await tab('/proxal bw stats no')).toEqual({ reachedServer: false, matches: ['Notch'] });
  });

  it('leaves every other command to the server', async () => {
    expect(await tab('/voidlessduos')).toEqual({ reachedServer: true, matches: undefined });
    expect(await tab('/msg No')).toEqual({ reachedServer: true, matches: undefined });
  });
});

describe('CommandHandler', () => {
  it('1. other message does NOT cancel the event', async () => {
    const event = await dispatchChat('hello');
    expect(event.cancelled).toBe(false);
  });

  it('2. /proxal server with no args sends server list and cancels', async () => {
    const event = await dispatchChat('/proxal server');
    expect(event.cancelled).toBe(true);
    expect(mockProxyCore.sendToClient).toHaveBeenCalled();
  });

  it('3. /proxal server hypixel calls switchTo and cancels', async () => {
    const event = await dispatchChat('/proxal server hypixel');
    expect(event.cancelled).toBe(true);
    expect(mockServerSwitcher.switchTo).toHaveBeenCalledWith('hypixel');
  });

  it('4. /proxal server unknownname sends error and cancels', async () => {
    mockServerSwitcher.list.mockReturnValue([{ name: 'hypixel', host: 'mc.hypixel.net', port: 25565 }]);
    const event = await dispatchChat('/proxal server unknownname');
    expect(event.cancelled).toBe(true);
    const callArg = mockProxyCore.sendToClient.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(JSON.stringify(callArg)).toContain('not found');
  });

  it('5. /proxal addserver test mc.test.net:25565 adds entry and sends confirmation', async () => {
    const event = await dispatchChat('/proxal addserver test mc.test.net:25565');
    expect(event.cancelled).toBe(true);
    expect(mockServerSwitcher.add).toHaveBeenCalledWith({ name: 'test', host: 'mc.test.net', port: 25565 });
  });

  it('6. /proxal removeserver test removes entry and sends confirmation', async () => {
    const event = await dispatchChat('/proxal removeserver test');
    expect(event.cancelled).toBe(true);
    expect(mockServerSwitcher.remove).toHaveBeenCalledWith('test');
  });

  it('7. /proxal plugins sends formatted plugin list', async () => {
    const event = await dispatchChat('/proxal plugins');
    expect(event.cancelled).toBe(true);
    expect(mockProxyCore.sendToClient).toHaveBeenCalled();
    const allMsgs = JSON.stringify(mockProxyCore.sendToClient.mock.calls);
    expect(allMsgs).toContain('Example');
  });

  it('8. /proxal reload myplugin calls reloadPlugin', async () => {
    const event = await dispatchChat('/proxal reload myplugin');
    expect(event.cancelled).toBe(true);
    expect(plugins.reload).toHaveBeenCalledWith('myplugin');
  });

  it('9. /proxal reload all calls reloadAll', async () => {
    const event = await dispatchChat('/proxal reload all');
    expect(event.cancelled).toBe(true);
    expect(plugins.reloadAll).toHaveBeenCalled();
  });

  it('/proxal dashboard links to the address the player used, with a code', async () => {
    const dashboard = { issueCode: () => 'ABCD-EFGH', signOut: vi.fn() };
    Object.assign(mockProxyCore, { getClientEndpoint: () => 'proxal.lan:25570' });
    Object.assign(commandHandler, { dashboard });
    await dispatchChat('/proxal dashboard');
    const [, sent] = mockProxyCore.sendToClient.mock.calls[0]!;
    expect((sent as { message: string }).message).toContain('"http://proxal.lan:25570/#ABCD-EFGH"');
    await dispatchChat('/proxal dashboard logout');
    expect(dashboard.signOut).toHaveBeenCalled();
  });

  it('10. /proxal ws on calls wsBroadcaster.enable', async () => {
    const event = await dispatchChat('/proxal ws on');
    expect(event.cancelled).toBe(true);
    expect(mockWsBroadcaster.enable).toHaveBeenCalledWith(8080);
  });

  it('11. /proxal ws off calls wsBroadcaster.disable', async () => {
    const event = await dispatchChat('/proxal ws off');
    expect(event.cancelled).toBe(true);
    expect(mockWsBroadcaster.disable).toHaveBeenCalled();
  });

  it('12. /proxal reauth calls proxyCore.triggerReauth()', async () => {
    const event = await dispatchChat('/proxal reauth');
    expect(event.cancelled).toBe(true);
    expect(mockProxyCore.triggerReauth).toHaveBeenCalledOnce();
  });

  it('/proxal x goes to the plugin that has it, and one that is a switch flips it', async () => {
    const run = vi.fn();
    const found = { plugin: 'example', label: 'Example', command: { toggle: false }, enabled: true, obstacle: null, run };
    plugins.findCommand.mockReturnValue(found);
    await dispatchChat('/proxal hello there');
    expect(run).toHaveBeenCalledWith(['there']);

    plugins.findCommand.mockReturnValue({ ...found, command: { toggle: true } });
    await dispatchChat('/proxal hello');
    expect(plugins.setEnabled).toHaveBeenLastCalledWith('example', false);
    plugins.findCommand.mockReturnValue({ ...found, command: { toggle: true }, enabled: false });
    await dispatchChat('/proxal hello');
    expect(plugins.setEnabled).toHaveBeenLastCalledWith('example', true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('16. unknown subcommand sends error message', async () => {
    const event = await dispatchChat('/proxal unknownxyz123');
    expect(event.cancelled).toBe(true);
    expect(mockProxyCore.sendToClient).toHaveBeenCalled();
    const msg = JSON.stringify(mockProxyCore.sendToClient.mock.calls[0]);
    expect(msg.toLowerCase()).toContain('unknown');
  });
});

describe('slow commands do not stall the packet queue', () => {
  /**
   * Every c2s packet is chained through one serialised queue in ProxyCore, so
   * a command awaited inside the chat handler delays the player's own movement
   * behind it. /proxal server was seen holding that queue for 3.7 seconds while
   * it reconnected.
   */
  it('returns from dispatch before a slow /proxal server finishes', async () => {
    let release!: () => void;
    mockServerSwitcher.switchTo.mockReturnValue(new Promise<void>((r) => { release = r; }));

    const event = bus.createEvent('c2s', 'chat', { message: '/proxal server hypixel' });
    let dispatched = false;
    const dispatch = bus.dispatch(event).then(() => { dispatched = true; });

    await dispatch;
    // The switch is still in flight, but the queue has already been handed back.
    expect(dispatched).toBe(true);
    expect(mockServerSwitcher.switchTo).toHaveBeenCalledWith('hypixel');
    expect(event.cancelled).toBe(true);

    release();
  });

  it('reports a detached failure in chat instead of rejecting the dispatch', async () => {
    mockServerSwitcher.switchTo.mockRejectedValue(new Error('upstream refused'));

    const event = bus.createEvent('c2s', 'chat', { message: '/proxal server hypixel' });
    await expect(bus.dispatch(event)).resolves.not.toThrow();

    await new Promise((resolve) => setImmediate(resolve));
    const lines = mockProxyCore.sendToClient.mock.calls
      .filter(([name]) => name === 'chat')
      .map(([, data]) => String((data as { message: string }).message));
    expect(lines.some(l => l.includes('upstream refused'))).toBe(true);
  });
});

describe('the /proxal menu', () => {
  function lastMessage(): string {
    const calls = mockProxyCore.sendToClient.mock.calls;
    return String((calls[calls.length - 1]?.[1] as { message: string }).message);
  }

  async function serverChat(text: string) {
    const event = bus.createEvent('s2c', 'chat', { message: JSON.stringify({ text }), position: 0 });
    await bus.dispatch(event);
    return event;
  }

  it('bare /proxal opens the tree instead of printing help', async () => {
    await dispatchChat('/proxal');
    const menu = lastMessage();
    expect(menu).toContain('System');
    expect(menu).toContain('/proxal menu close');
    expect(menu).not.toContain('Reload plugin(s)');
  });

  it('/proxal help still prints the full command list', async () => {
    await dispatchChat('/proxal help');
    expect(lastMessage()).toContain('Reload plugin(s)');
  });

  it('mutes server chat while open and lets it through after /proxal menu close', async () => {
    await dispatchChat('/proxal');
    expect((await serverChat('lobby spam')).cancelled).toBe(true);

    await dispatchChat('/proxal menu close');
    expect(lastMessage()).toContain('Show 1 hidden message');
    expect((await serverChat('after')).cancelled).toBe(false);

    await dispatchChat('/proxal menu replay');
    expect(lastMessage()).toContain('lobby spam');
  });

  it('typing normal chat closes the menu and still sends the message', async () => {
    await dispatchChat('/proxal');
    expect(commandHandler.menu.isOpen()).toBe(true);
    const event = await dispatchChat('gg');
    expect(event.cancelled).toBe(false);
    expect(commandHandler.menu.isOpen()).toBe(false);
  });

  it('plain command output does not open the menu', async () => {
    await dispatchChat('/proxal help');
    expect(commandHandler.menu.isOpen()).toBe(false);
  });
});

describe('/proxal as a whole word', () => {
  it.each(['/voidlessduos', '/voidless2s'])('leaves %s to the plugin that owns it', async (message) => {
    const event = await dispatchChat(message);
    expect(event.cancelled).toBe(false);
    expect(mockProxyCore.sendToClient).not.toHaveBeenCalled();
  });

  it.each(['/proxal', '/proxal help'])('still handles %s', async (message) => {
    expect((await dispatchChat(message)).cancelled).toBe(true);
  });
});
