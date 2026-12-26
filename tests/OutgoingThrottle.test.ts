import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { legalChat, OutgoingThrottle, OutgoingThrottleConfig } from '../src/core/OutgoingThrottle';

const BASE: OutgoingThrottleConfig = {
  enabled: true,
  minGapMs: 900,
  jitterMs: 0,
  burst: 2,
  dedupeWindowMs: 2500,
  maxQueue: 12,
};

function setup(overrides: Partial<OutgoingThrottleConfig> = {}) {
  const config = { ...BASE, ...overrides };
  const sent: string[] = [];
  const drops: Array<{ command: string; reason: string }> = [];
  const throttle = new OutgoingThrottle({
    getConfig: () => config,
    send: (command) => sent.push(command),
    random: () => 0,
    onDrop: (command, reason) => drops.push({ command, reason }),
  });
  return { throttle, sent, drops, config };
}

describe('OutgoingThrottle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets the burst through immediately and paces the rest', () => {
    const { throttle, sent } = setup();

    throttle.submit('/a');
    throttle.submit('/b');
    throttle.submit('/c');

    // burst = 2, so /c has to wait.
    expect(sent).toEqual(['/a', '/b']);

    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['/a', '/b', '/c']);
  });

  it('drains a long queue one command per gap', () => {
    const { throttle, sent } = setup();

    for (let i = 0; i < 6; i++) throttle.submit(`/cmd${i}`);
    expect(sent).toHaveLength(2);

    for (let i = 0; i < 4; i++) vi.advanceTimersByTime(900);
    expect(sent).toHaveLength(6);
    expect(sent).toEqual(['/cmd0', '/cmd1', '/cmd2', '/cmd3', '/cmd4', '/cmd5']);
  });

  it('collapses a party-join flood of identical commands into one', () => {
    const { throttle, sent, drops } = setup();

    // Ten members joining at once used to mean ten /chat p in a few ms.
    for (let i = 0; i < 10; i++) throttle.submit('/chat p');

    expect(sent).toEqual(['/chat p']);
    expect(drops).toHaveLength(9);
    expect(drops.every(d => d.reason === 'duplicate')).toBe(true);
  });

  it('allows the same command again once the dedupe window has passed', () => {
    const { throttle, sent } = setup();

    throttle.submit('/who');
    expect(sent).toEqual(['/who']);

    vi.advanceTimersByTime(2499);
    throttle.submit('/who');
    expect(sent).toEqual(['/who']);

    vi.advanceTimersByTime(2);
    throttle.submit('/who');
    expect(sent).toEqual(['/who', '/who']);
  });

  it('never deduplicates a command the player typed', () => {
    const { throttle, sent } = setup();

    throttle.submit('/party accept Bob', 'user');
    throttle.submit('/party accept Bob', 'user');

    expect(sent).toEqual(['/party accept Bob', '/party accept Bob']);
  });

  it('drops automatic commands once the queue is full', () => {
    const { throttle, sent, drops } = setup({ maxQueue: 3, dedupeWindowMs: 0 });

    // 2 leave on the burst, 3 fill the queue, the rest are refused.
    for (let i = 0; i < 8; i++) throttle.submit(`/cmd${i}`);

    expect(sent).toHaveLength(2);
    expect(throttle.stats().queued).toBe(3);
    expect(drops).toHaveLength(3);
    expect(drops.every(d => d.reason === 'queue-full')).toBe(true);
  });

  it('evicts an automatic command rather than refusing a typed one', () => {
    const { throttle, sent } = setup({ maxQueue: 2, dedupeWindowMs: 0 });

    throttle.submit('/burst1');
    throttle.submit('/burst2');
    throttle.submit('/auto1');
    throttle.submit('/auto2');
    throttle.submit('/typed', 'user');

    // /auto2 was the newest automatic entry, so it made room for /typed.
    vi.advanceTimersByTime(900 * 3);
    expect(sent).toEqual(['/burst1', '/burst2', '/auto1', '/typed']);
  });

  it('spreads the drain by up to jitterMs', () => {
    const config = { ...BASE, jitterMs: 400 };
    const sent: string[] = [];
    const throttle = new OutgoingThrottle({
      getConfig: () => config,
      send: (c) => sent.push(c),
      random: () => 1,
    });

    throttle.submit('/a');
    throttle.submit('/b');
    throttle.submit('/c');

    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['/a', '/b']);
    vi.advanceTimersByTime(400);
    expect(sent).toEqual(['/a', '/b', '/c']);
  });

  it('clear() discards the backlog so it is not replayed after a reconnect', () => {
    const { throttle, sent } = setup();

    for (let i = 0; i < 6; i++) throttle.submit(`/cmd${i}`);
    expect(sent).toHaveLength(2);

    throttle.clear();
    vi.advanceTimersByTime(10_000);

    expect(sent).toHaveLength(2);
    expect(throttle.stats().queued).toBe(0);
  });

  it('clear() restores the full burst budget for the new connection', () => {
    const { throttle, sent } = setup();

    throttle.submit('/a');
    throttle.submit('/b');
    throttle.submit('/c');
    expect(sent).toHaveLength(2);

    throttle.clear();
    throttle.submit('/x');
    throttle.submit('/y');
    expect(sent).toEqual(['/a', '/b', '/x', '/y']);
  });

  it('writes straight through when disabled', () => {
    const { throttle, sent } = setup({ enabled: false });

    for (let i = 0; i < 10; i++) throttle.submit('/chat p');
    expect(sent).toHaveLength(10);
  });

  it('keeps the dedupe map from growing without bound', () => {
    const { throttle } = setup({ dedupeWindowMs: 1000, burst: 1 });

    for (let i = 0; i < 50; i++) {
      throttle.submit(`/cmd${i}`);
      vi.advanceTimersByTime(1500);
    }

    const map = (throttle as unknown as { lastSentAt: Map<string, number> }).lastSentAt;
    expect(map.size).toBeLessThanOrEqual(2);
  });

  it('reports what it sent and dropped', () => {
    const { throttle } = setup();

    throttle.submit('/who');
    throttle.submit('/who');
    expect(throttle.stats()).toMatchObject({ sent: 1, droppedDuplicate: 1, droppedQueueFull: 0 });
  });
});

describe('legalChat', () => {
  it('cuts to the 100 characters a 1.8 server allows, command included', () => {
    expect(legalChat(`/pc ${'x'.repeat(173)}`)).toBe(`/pc ${'x'.repeat(96)}`);
    expect(legalChat(`${'x'.repeat(99)}😀`)).toBe('x'.repeat(99));
  });

  it('drops colour codes and control characters', () => {
    expect(legalChat('/pc §cred\n\u0007 §')).toBe('/pc red ');
  });
});
