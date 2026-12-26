import { describe, it, expect, beforeEach } from 'vitest';
import { ProxyCore } from '../src/core/ProxyCore';
import { PacketBus } from '../src/core/PacketBus';
import { Logger } from '../src/utils/Logger';
import { FakeClient } from './helpers/fakeClient';

/**
 * minecraft-protocol's pluginChannels plugin rewrites `packet.data` in place for
 * any channel it has registered (it always registers REGISTER/UNREGISTER), and
 * it does so on the `custom_payload` event — which fires immediately after the
 * `packet` event our relay listens on. A relay that defers work to a microtask
 * therefore sees the rewritten object, not the one that came off the wire, and
 * hands the downstream serializer a string array where a restBuffer belongs.
 */
/** Emits `packet` exactly the way minecraft-protocol does, mutation included. */
function emitCustomPayload(client: FakeClient, from: FakeClient, channel: string, payload: Buffer, rewrite?: unknown): void {
  const data: Record<string, unknown> = { channel, data: payload };
  const whole = from.serializer.createPacketBuffer({ name: 'custom_payload', params: { ...data } });
  client.emit('packet', data, { state: 'play', name: 'custom_payload' }, whole, whole);
  if (rewrite) data['data'] = rewrite; // what onCustomPayload does, synchronously, right after
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('packet relay vs. in-place mutation by minecraft-protocol', () => {
  let proxy: ProxyCore;
  let upstream: FakeClient;
  let downstream: FakeClient;

  beforeEach(() => {
    const bus = new PacketBus(false);
    // Without a handler the bytes are passed on as they came, and no field is looked at.
    bus.on('s2c', '*', () => {});
    bus.on('c2s', '*', () => {});
    proxy = new ProxyCore(
      {} as never,
      bus,
      {} as never,
      {} as never,
      '/tmp',
      new Logger('/tmp'),
      { admit: () => true },
    );
    upstream = new FakeClient(false);
    downstream = new FakeClient(true);
    const internals = proxy as unknown as Record<string, unknown>;
    internals['downstream'] = downstream;
    internals['upstream'] = upstream;
    internals['isBridging'] = true;
    (internals['startBridging'] as (c: FakeClient) => void).call(proxy, upstream);
    (internals['relayClient'] as (c: FakeClient) => void).call(proxy, downstream);
  });

  it('forwards the rest-buffer that arrived, not the array mc-protocol swapped in', async () => {
    emitCustomPayload(upstream, downstream, 'REGISTER', Buffer.from('MC|Brand\0'), ['MC|Brand']);
    await flush();

    expect(downstream.written).toHaveLength(1);
    const relayed = downstream.written[0]!.data;
    expect(relayed['channel']).toBe('REGISTER');
    expect(Buffer.isBuffer(relayed['data'])).toBe(true);
    expect((relayed['data'] as Buffer).toString()).toBe('MC|Brand\0');
  });

  it('is unaffected on channels mc-protocol does not rewrite', async () => {
    const payload = Buffer.from('lunarclient');
    emitCustomPayload(upstream, downstream, 'MC|Brand', payload);
    await flush();

    expect(downstream.written).toHaveLength(1);
    expect(downstream.written[0]!.data['data']).toEqual(payload);
  });

  it('applies the same protection to the client-to-server direction', async () => {
    emitCustomPayload(downstream, upstream, 'REGISTER', Buffer.from('MC|Brand\0'), ['MC|Brand']);
    await flush();

    expect(upstream.written).toHaveLength(1);
    expect(Buffer.isBuffer(upstream.written[0]!.data['data'])).toBe(true);
  });
});

describe('slow dispatch warning', () => {
  function setup() {
    const warnings: string[] = [];
    const bus = new PacketBus(false);
    const log = new Logger('/tmp');
    log.warn = (msg: string) => { warnings.push(msg); };
    const proxy = new ProxyCore({} as never, bus, {} as never, {} as never, '/tmp', log, { admit: () => true });
    const internals = proxy as unknown as Record<string, unknown>;
    internals['isBridging'] = true;
    return { proxy, internals, warnings };
  }

  it('warns when a handler held the queue while bridging', () => {
    const { proxy, warnings } = setup();
    (proxy as unknown as {
      warnIfSlow: (d: string, n: string, t: number) => void;
    }).warnIfSlow('c2s', 'chat', Date.now() - 500);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("c2s 'chat'");
  });

  it('stays quiet when the handler tore the bridge down', () => {
    const { proxy, internals, warnings } = setup();
    // What /proxal server does: the switch stops bridging before the dispatch
    // that started it returns, so there is no queue left to have delayed.
    internals['isBridging'] = false;
    (proxy as unknown as {
      warnIfSlow: (d: string, n: string, t: number) => void;
    }).warnIfSlow('c2s', 'chat', Date.now() - 500);
    expect(warnings).toHaveLength(0);
  });
});
