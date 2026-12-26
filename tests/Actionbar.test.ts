import { describe, it, expect, vi } from 'vitest';
import { ActionbarHub } from '../src/core/Actionbar';
import { PacketBus } from '../src/core/PacketBus';

describe('ActionbarHub', () => {
  function hub(painted: string[]): ActionbarHub {
    return new ActionbarHub({ send: (text) => painted.push(text), intervalMs: 1000 });
  }

  it('paints sources in priority order, lowest first', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });
    bar.add({ name: 'bedwars', priority: 0, render: () => '§cRed' });

    bar.tick();
    expect(painted).toEqual(['§cRed §8» §aSong']);
  });

  it('leaves out sources with nothing to say', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'bedwars', priority: 0, render: () => null });
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });

    bar.tick();
    expect(painted).toEqual(['§aSong']);
  });

  it('sends nothing at all when every source is empty', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'bedwars', priority: 0, render: () => null });
    bar.add({ name: 'spotify', priority: 100, render: () => '' });

    bar.tick();
    expect(painted).toEqual([]);
    expect(bar.compose()).toBeNull();
  });

  it('keeps painting when one source throws', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'broken', priority: 0, render: () => { throw new Error('boom'); } });
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });

    bar.tick();
    expect(painted).toEqual(['§aSong']);
  });

  it('replaces a source registered twice under one name', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'spotify', priority: 100, render: () => 'old' });
    bar.add({ name: 'spotify', priority: 100, render: () => 'new' });

    bar.tick();
    expect(painted).toEqual(['new']);
  });

  it('drops a removed source, so an unloaded plugin stops painting', () => {
    const painted: string[] = [];
    const bar = hub(painted);
    bar.add({ name: 'bedwars', priority: 0, render: () => '§cRed' });
    bar.add({ name: 'plugin:tnttag', priority: 200, render: () => '§4Steve' });

    bar.remove('plugin:tnttag');
    bar.tick();

    expect(painted).toEqual(['§cRed']);
  });

  it('repaints on its own timer, and stops when told to', () => {
    vi.useFakeTimers();
    try {
      const painted: string[] = [];
      const bar = hub(painted);
      bar.add({ name: 'spotify', priority: 0, render: () => '§aSong' });

      bar.start();
      vi.advanceTimersByTime(3000);
      expect(painted.length).toBeGreaterThanOrEqual(3);

      bar.stop();
      const seen = painted.length;
      vi.advanceTimersByTime(3000);
      expect(painted).toHaveLength(seen);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starting twice runs one timer, not two', () => {
    vi.useFakeTimers();
    try {
      const painted: string[] = [];
      const bar = hub(painted);
      bar.add({ name: 'spotify', priority: 0, render: () => '§aSong' });

      bar.start();
      bar.start();
      vi.advanceTimersByTime(1000);
      expect(painted).toHaveLength(1);
      bar.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ActionbarHub and the server\'s own line', () => {
  /** Sends what Hypixel sends on the bar outside BedWars, and reports the packet. */
  async function paint(bus: PacketBus, text: string, position = 2) {
    const event = bus.createEvent('s2c', 'chat', {
      message: JSON.stringify({ text: '', extra: [{ text, color: 'aqua' }] }),
      position,
    });
    await bus.dispatch(event);
    return event;
  }

  function setup(now: () => number = () => 0) {
    const painted: string[] = [];
    const bus = new PacketBus(false);
    const bar = new ActionbarHub({ send: (text) => painted.push(text), intervalMs: 1000, now });
    bar.subscribe(bus);
    return { painted, bus, bar };
  }

  it('paints its own segments behind the mode\'s line instead of over it', async () => {
    const { painted, bus, bar } = setup();
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });
    // The hub only takes the bar over once it knows it has something to say.
    bar.tick();
    painted.length = 0;

    const event = await paint(bus, 'Mana 300/300');
    expect(event.cancelled).toBe(true);
    expect(painted).toEqual(['§bMana 300/300 §8» §aSong']);
  });

  it('leaves the mode\'s line alone while we have nothing to add', async () => {
    const { painted, bus, bar } = setup();
    bar.add({ name: 'spotify', priority: 100, render: () => null });
    bar.tick();

    const event = await paint(bus, 'Mana 300/300');
    expect(event.cancelled).toBe(false);
    expect(painted).toEqual([]);
    expect(bar.compose()).toBeNull();
  });

  it('ignores ordinary chat', async () => {
    const { bus, bar } = setup();
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });
    bar.tick();

    const event = await paint(bus, 'Someone said something', 0);
    expect(event.cancelled).toBe(false);
    expect(bar.compose()).toBe('§aSong');
  });

  it('drops the held line once the mode stops writing one', async () => {
    let clock = 0;
    const { bus, bar } = setup(() => clock);
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });
    bar.tick();

    await paint(bus, 'Mana 300/300');
    expect(bar.compose()).toBe('§bMana 300/300 §8» §aSong');

    clock = 4000;
    expect(bar.compose()).toBe('§aSong');
  });

  it('forgets the mode\'s line on stop', async () => {
    const { bus, bar } = setup();
    bar.add({ name: 'spotify', priority: 100, render: () => '§aSong' });
    bar.tick();
    await paint(bus, 'Mana 300/300');

    bar.stop();
    expect(bar.compose()).toBe('§aSong');
  });
});
