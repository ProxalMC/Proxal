import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { MenuSession, MENU_BUFFER_LIMIT, MENU_IDLE_MS } from '../src/core/MenuSession';

let bus: PacketBus;
let sent: Array<Record<string, unknown>>;
let session: MenuSession;

async function serverChat(text: string, position = 0) {
  const event = bus.createEvent('s2c', 'chat', { message: JSON.stringify({ text }), position });
  await bus.dispatch(event);
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  bus = new PacketBus(false);
  sent = [];
  session = new MenuSession(bus, (_name, data) => sent.push(data));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MenuSession', () => {
  it('lets chat through while closed', async () => {
    const event = await serverChat('hello');
    expect(event.cancelled).toBe(false);
  });

  it('holds server chat while open', async () => {
    session.touch();
    const event = await serverChat('hello');
    expect(event.cancelled).toBe(true);
  });

  it('never touches the action bar', async () => {
    session.touch();
    const event = await serverChat('§aaction', 2);
    expect(event.cancelled).toBe(false);
  });

  it('runs after the parsers, so they still see every line', async () => {
    const seen: string[] = [];
    bus.on('s2c', 'chat', (event) => {
      seen.push((event.data as { message: string }).message);
    });
    session.touch();
    await serverChat('game started');
    expect(seen).toHaveLength(1);
  });

  it('offers the held lines back on close, with a count', async () => {
    session.touch();
    await serverChat('one');
    await serverChat('two');
    session.close();

    expect(session.isOpen()).toBe(false);
    expect(sent).toHaveLength(1);
    const line = sent[0].message as string;
    expect(line).toContain('Show 2 hidden messages');
    expect(line).toContain('/proxal menu replay');
  });

  it('offers no replay button when nothing was held', () => {
    session.touch();
    session.close();
    expect(sent[0].message as string).not.toContain('/proxal menu replay');
  });

  it('replays the held packets unchanged, once', async () => {
    session.touch();
    await serverChat('one');
    await serverChat('two');
    session.close();
    sent = [];

    expect(session.replay()).toBe(2);
    expect(sent.map(d => JSON.parse(d.message as string).text)).toEqual(['one', 'two']);
    expect(sent[0].position).toBe(0);
    expect(session.replay()).toBe(0);
  });

  it('closes by itself after the idle timeout, and each touch extends it', async () => {
    session.touch();
    vi.advanceTimersByTime(MENU_IDLE_MS - 1000);
    session.touch();
    vi.advanceTimersByTime(MENU_IDLE_MS - 1000);
    expect(session.isOpen()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(session.isOpen()).toBe(false);
    expect((await serverChat('after')).cancelled).toBe(false);
  });

  it('keeps at most the buffer limit and reports the rest as dropped', async () => {
    session.touch();
    for (let i = 0; i < MENU_BUFFER_LIMIT + 3; i++) await serverChat(`line ${i}`);
    session.close();
    sent = [];

    expect(session.replay()).toBe(MENU_BUFFER_LIMIT);
    expect(sent[sent.length - 1].message as string).toContain('+3 more were dropped');
  });

  it('starts a fresh buffer on the next open', async () => {
    session.touch();
    await serverChat('old');
    session.close();
    session.touch();
    session.close();
    sent = [];
    expect(session.replay()).toBe(0);
  });
});
