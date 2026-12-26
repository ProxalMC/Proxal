import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { createDashboardToken } from '../src/ws/DashboardToken';
import { WebSocketBroadcaster } from '../src/ws/WebSocketBroadcaster';
import WebSocket from 'ws';
import { freePort } from './helpers/proxy';

const TOKEN = 'a'.repeat(64);
let broadcaster: WebSocketBroadcaster;

beforeEach(() => {
  broadcaster = new WebSocketBroadcaster(() => TOKEN);
});

afterEach(async () => {
  broadcaster.disable();
  // Give time for server to close
  await new Promise(res => setTimeout(res, 50));
});

describe('WebSocketBroadcaster', () => {
  it('1. broadcast() before enable() does nothing and does not throw', () => {
    expect(() => broadcaster.broadcast({ type: 'connect', clientAddress: '127.0.0.1' })).not.toThrow();
  });

  it('2. after enable(port), a client connecting receives JSON events', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    await new Promise(res => setTimeout(res, 30));

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    const message = await new Promise<string>((resolve, reject) => {
      ws.on('message', (data) => resolve(data.toString()));
      ws.on('error', reject);
      setTimeout(() => reject(new Error('timeout')), 1000);
    });

    ws.close();
    const parsed = JSON.parse(message);
    expect(parsed.type).toBe('connected');
  });

  it('3. broadcast(event) sends event to all open clients', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    await new Promise(res => setTimeout(res, 30));

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    await new Promise<void>((resolve) => { ws.on('open', () => resolve()); });

    // Skip welcome message
    const messages: string[] = [];
    ws.on('message', (d) => messages.push(d.toString()));

    broadcaster.broadcast({ type: 'connect', clientAddress: '10.0.0.1' });
    await new Promise(res => setTimeout(res, 30));

    ws.close();
    const events = messages.map(m => JSON.parse(m));
    const connectEvent = events.find(e => e.type === 'connect');
    expect(connectEvent).toBeDefined();
    expect(connectEvent.clientAddress).toBe('10.0.0.1');
  });

  it('4. clients with readyState !== OPEN are skipped', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    await new Promise(res => setTimeout(res, 30));

    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    await new Promise<void>((resolve) => { ws.on('open', () => resolve()); });

    // Manually close the client-side (server still has the client in wss.clients)
    ws.close();
    await new Promise(res => setTimeout(res, 30));

    // broadcast should not throw even with closed client
    expect(() => broadcaster.broadcast({ type: 'disconnect', reason: 'test' })).not.toThrow();
  });

  it('5. disable() closes the server and running returns false', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    await new Promise(res => setTimeout(res, 30));

    expect(broadcaster.running).toBe(true);
    broadcaster.disable();
    await new Promise(res => setTimeout(res, 50));
    expect(broadcaster.running).toBe(false);
  });

  it('6. calling enable() twice does not start a second server', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    broadcaster.enable(port);  // second call should be no-op

    await new Promise(res => setTimeout(res, 30));
    expect(broadcaster.running).toBe(true);

    broadcaster.disable();
    await new Promise(res => setTimeout(res, 50));
    expect(broadcaster.running).toBe(false);
  });
});

describe('WebSocketBroadcaster failures', () => {
  it('reports a port that is already taken instead of throwing', async () => {
    const blocker = net.createServer();
    await new Promise<void>(res => blocker.listen(0, '127.0.0.1', res));
    const errors: string[] = [];
    const b = new WebSocketBroadcaster(() => TOKEN, m => errors.push(m));
    b.enable((blocker.address() as net.AddressInfo).port);
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(b.running).toBe(false);
    blocker.close();
  });

  it('survives a malformed frame and still serves other clients', async () => {
    const port = await freePort();
    broadcaster.enable(port);
    const bad = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    await new Promise(res => bad.on('open', res));
    const closed = new Promise(res => bad.on('close', res));
    (bad as unknown as { _socket: net.Socket })._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
    await closed;

    const good = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`);
    const hello = await new Promise(res => good.on('message', d => res(JSON.parse(d.toString()).type)));
    expect(hello).toBe('connected');
  });
});

describe('stream access', () => {
  it.each(['', '/', '/?token=x', '?token=', '?token=wrong', `?token=${'b'.repeat(64)}`])('refuses "%s"', async (query) => {
    const port = await freePort();
    broadcaster.enable(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { origin: 'null' });
    const outcome = await new Promise(res => { ws.on('open', () => res('open')); ws.on('error', e => res(e.message)); });
    expect(outcome).toContain('401');
  });

  it('listens on loopback only', async () => {
    broadcaster.enable(await freePort());
    const wss = (broadcaster as unknown as { wss: { address(): net.AddressInfo | null } }).wss;
    await vi.waitFor(() => expect(wss.address()?.address).toBe('127.0.0.1'));
  });

  it('writes a new private token each time', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-token-'));
    const file = path.join(dir, 'token.js');
    const token = createDashboardToken(file);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(createDashboardToken(file)).not.toBe(token);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(token);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.rmSync(dir, { recursive: true });
  });
});
