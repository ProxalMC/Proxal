import { describe, it, expect, vi } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';

describe('PacketBus', () => {
  it('1. registered handler is called when matching direction+name dispatched', async () => {
    const bus = new PacketBus(false);
    const handler = vi.fn();
    bus.on('s2c', 'chat', handler);
    const event = bus.createEvent('s2c', 'chat', { message: 'hello' });
    await bus.dispatch(event);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('2. wildcard handler called for every packet on that direction', async () => {
    const bus = new PacketBus(false);
    const handler = vi.fn();
    bus.on('s2c', '*', handler);
    const e1 = bus.createEvent('s2c', 'chat', {});
    const e2 = bus.createEvent('s2c', 'login', {});
    await bus.dispatch(e1);
    await bus.dispatch(e2);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('3. cancel() sets cancelled=true and stops subsequent named handlers', async () => {
    const bus = new PacketBus(false);
    const first = vi.fn((e: { cancel: () => void }) => e.cancel());
    const second = vi.fn();
    bus.on('s2c', 'chat', first);
    bus.on('s2c', 'chat', second);
    const event = bus.createEvent('s2c', 'chat', {});
    await bus.dispatch(event);
    expect(event.cancelled).toBe(true);
    expect(second).not.toHaveBeenCalled();
  });

  it('4. cancel() also stops wildcard handlers from running', async () => {
    const bus = new PacketBus(false);
    const named = vi.fn((e: { cancel: () => void }) => e.cancel());
    const wildcard = vi.fn();
    bus.on('s2c', 'chat', named);
    bus.on('s2c', '*', wildcard);
    const event = bus.createEvent('s2c', 'chat', {});
    await bus.dispatch(event);
    expect(wildcard).not.toHaveBeenCalled();
  });

  it('5. mutation by handler A is visible to handler B', async () => {
    const bus = new PacketBus(true); // unsafeMode so canModify=true for all
    const handlerA = vi.fn((e: { data: Record<string, unknown> }) => { e.data['extra'] = 42; });
    let seenData: Record<string, unknown> = {};
    const handlerB = vi.fn((e: { data: Record<string, unknown> }) => { seenData = { ...e.data }; });
    bus.on('s2c', 'chat', handlerA);
    bus.on('s2c', 'chat', handlerB);
    await bus.dispatch(bus.createEvent('s2c', 'chat', { msg: 'hi' }));
    expect(seenData['extra']).toBe(42);
  });

  it('6. async handler is fully awaited before dispatch resolves', async () => {
    const bus = new PacketBus(false);
    const order: number[] = [];
    bus.on('s2c', 'chat', async () => {
      await new Promise(res => setTimeout(res, 10));
      order.push(1);
    });
    bus.on('s2c', 'chat', () => { order.push(2); });
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(order).toEqual([1, 2]);
  });

  it('7. c2s handler not called for s2c dispatch and vice versa', async () => {
    const bus = new PacketBus(false);
    const c2sHandler = vi.fn();
    const s2cHandler = vi.fn();
    bus.on('c2s', 'chat', c2sHandler);
    bus.on('s2c', 'chat', s2cHandler);
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(c2sHandler).not.toHaveBeenCalled();
    expect(s2cHandler).toHaveBeenCalledOnce();
  });

  it('8. off() removes a handler so it no longer fires', async () => {
    const bus = new PacketBus(false);
    const handler = vi.fn();
    bus.on('s2c', 'chat', handler);
    bus.off('s2c', 'chat', handler);
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(handler).not.toHaveBeenCalled();
  });

  it('9. multiple handlers run in registration order', async () => {
    const bus = new PacketBus(false);
    const order: number[] = [];
    bus.on('s2c', 'chat', () => { order.push(1); });
    bus.on('s2c', 'chat', () => { order.push(2); });
    bus.on('s2c', 'chat', () => { order.push(3); });
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(order).toEqual([1, 2, 3]);
  });

  it('10. cancel() on an unsafe packet is a no-op when unsafeMode=false', async () => {
    const bus = new PacketBus(false);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const event = bus.createEvent('s2c', 'keep_alive', {});
    expect(event.canModify).toBe(false);
    event.cancel();
    expect(event.cancelled).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('11. handlers run in ascending priority order', async () => {
    const bus = new PacketBus(false);
    const order: number[] = [];
    bus.on('s2c', 'chat', () => { order.push(2); }, 2);
    bus.on('s2c', 'chat', () => { order.push(0); }, 0);
    bus.on('s2c', 'chat', () => { order.push(1); }, 1);
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(order).toEqual([0, 1, 2]);
  });

  it('12. when unsafeMode=true, cancel() on unsafe packet works normally', async () => {
    const bus = new PacketBus(true);
    const event = bus.createEvent('s2c', 'keep_alive', {});
    expect(event.canModify).toBe(true);
    event.cancel();
    expect(event.cancelled).toBe(true);
  });

  it('keeps going, uncancelled, when a handler throws', async () => {
    const errors: string[] = [];
    const bus = new PacketBus(false, m => errors.push(m));
    const after = vi.fn();
    bus.on('s2c', 'update_health', () => { throw new Error('plugin bug'); });
    bus.on('s2c', 'update_health', after);
    const event = bus.createEvent('s2c', 'update_health', {});
    await bus.dispatch(event);
    expect(after).toHaveBeenCalledOnce();
    expect(event.cancelled).toBe(false);
    expect(errors[0]).toContain('plugin bug');
  });

  it('does not skip a handler when an earlier one unregisters itself', async () => {
    const bus = new PacketBus(false);
    const first = () => bus.off('s2c', 'chat', first);
    const second = vi.fn();
    bus.on('s2c', 'chat', first);
    bus.on('s2c', 'chat', second);
    await bus.dispatch(bus.createEvent('s2c', 'chat', {}));
    expect(second).toHaveBeenCalledOnce();
  });
});
