import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ProxyCore } from '../src/core/ProxyCore';
import { GameStateTracker } from '../src/core/GameStateTracker';
import { PacketBus } from '../src/core/PacketBus';
import { Logger } from '../src/utils/Logger';
import { DEFAULT_CONFIG } from '../src/types/config';
import { ProxyEvent } from '../src/types/events';
import { FakeClient } from './helpers/fakeClient';

function build() {
  const config = structuredClone(DEFAULT_CONFIG);
  const proxy = new ProxyCore(
    config,
    new PacketBus(false),
    new GameStateTracker(),
    {} as never,
    '/tmp',
    new Logger('/tmp'),
    { admit: () => true },
  );
  const upstream = new FakeClient(false);
  const internals = proxy as unknown as Record<string, unknown>;
  internals['upstream'] = upstream;
  internals['isBridging'] = true;

  const events: ProxyEvent[] = [];
  proxy.on('proxyEvent', (e: ProxyEvent) => events.push(e));

  // connectUpstream announces the server before it opens any
  // socket, so stubbing the connect itself leaves that part intact.
  internals['_connectUpstreamOnline'] = () => Promise.resolve();
  internals['_connectUpstreamWithSession'] = () => Promise.resolve();

  return { proxy, upstream, events, config, internals };
}

it('announces every connection before it opens, also one to the same server again', async () => {
  const { proxy, events } = build();
  expect(proxy.getServerName()).toBeNull();
  const entry = { name: 'smp', host: 'play.example.com', port: 25565 };
  await proxy.connectUpstream(entry);
  await proxy.connectUpstream(entry);
  expect(proxy.getServerName()).toBe('smp');
  expect(events).toEqual([1, 2].map(() => ({ type: 'connecting', server: 'smp', host: 'play.example.com' })));
});

describe('sendToServer routing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('paces injected commands instead of writing them all at once', () => {
    const { proxy, upstream } = build();

    for (let i = 0; i < 5; i++) proxy.sendToServer('chat', { message: `/cmd${i}` });

    // burst = 2 by default; the rest are queued.
    expect(upstream.written).toHaveLength(2);
    vi.advanceTimersByTime(5000);
    expect(upstream.written).toHaveLength(5);
    expect(upstream.written.map(w => w.data['message'])).toEqual([
      '/cmd0', '/cmd1', '/cmd2', '/cmd3', '/cmd4',
    ]);
  });

  it('collapses a repeated automatic command', () => {
    const { proxy, upstream } = build();

    for (let i = 0; i < 8; i++) proxy.sendToServer('chat', { message: '/chat p' });

    vi.advanceTimersByTime(5000);
    expect(upstream.written).toHaveLength(1);
  });

  it('leaves non-chat packets unthrottled', () => {
    const { proxy, upstream } = build();

    for (let i = 0; i < 6; i++) proxy.sendToServer('position', { x: i, y: 0, z: 0, onGround: true });

    expect(upstream.written).toHaveLength(6);
  });

  it('drops the queue on disconnect rather than replaying it', () => {
    const { proxy, upstream, internals } = build();

    for (let i = 0; i < 6; i++) proxy.sendToServer('chat', { message: `/cmd${i}` });
    expect(upstream.written).toHaveLength(2);

    proxy.disconnectUpstream();
    internals['upstream'] = upstream; // a fresh connection, same spy
    internals['isBridging'] = true;
    vi.advanceTimersByTime(10_000);

    expect(upstream.written).toHaveLength(2);
  });

  it('reports queue depth and drops', () => {
    const { proxy } = build();

    proxy.sendToServer('chat', { message: '/who' });
    proxy.sendToServer('chat', { message: '/who' });

    expect(proxy.getOutgoingStats()).toMatchObject({ sent: 1, droppedDuplicate: 1 });
  });
});
