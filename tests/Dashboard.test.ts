import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import WebSocket from 'ws';
import { Dashboard, DashboardPlugins, DashboardStore } from '../src/ws/Dashboard';
import { ProxyRig, wait } from './helpers/proxy';

type Message = { type: string; [key: string]: unknown };

let dir: string;
let rig: ProxyRig;
let dashboard: Dashboard;
const pages: WebSocket[] = [];
const create = () => new Dashboard({ dir: path.join(__dirname, '..', 'dashboard'), keyFile: path.join(dir, 'sub', 'key'), icons: () => ({ x: 'beds' }) }, 1000);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-dashboard-'));
  rig = new ProxyRig();
  await rig.start();
  dashboard = create();
  const web = http.createServer(dashboard.serve);
  dashboard.attach(web);
  rig.proxy.serveWeb(web, 300);
});
afterEach(async () => {
  vi.useRealTimers();
  // Or stopping waits a second for each to hang up.
  for (const page of pages.splice(0)) page.terminate();
  await rig.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

function open(first: unknown, options: WebSocket.ClientOptions = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${rig.port}/stream`, options);
  pages.push(ws);
  ws.on('open', () => { if (first !== undefined) ws.send(typeof first === 'string' ? first : JSON.stringify(first)); });
  const got: Message[] = [];
  ws.on('message', data => got.push(JSON.parse(data.toString())));
  ws.on('error', () => {});
  const closed = new Promise<number>(resolve => ws.on('close', resolve));
  const hello = new Promise<Message>(resolve => ws.once('message', data => resolve(JSON.parse(data.toString()))));
  return { ws, got, closed, hello };
}
const signIn = async () => (await open({ code: dashboard.issueCode() }).hello)['key'] as string;

/** As raw bytes, since fetch would tidy up the path. */
function get(url: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(rig.port, '127.0.0.1', () => socket.write(`GET ${url} HTTP/1.1\r\nHost: x\r\n\r\n`));
    let answer = '';
    socket.on('data', (data) => { answer += data; });
    socket.on('close', () => resolve(answer));
  });
}

describe('files', () => {
  it('serves the page and every file it asks for', async () => {
    const page = await get('/');
    expect(page).toContain('200 OK');
    expect(page).toContain("default-src 'self'");
    const links = [...page.matchAll(/(?:href|src)="([^"#]+)"/g)].map(m => `/${m[1]}`);
    expect(links).toHaveLength(6);
    const css = await get('/design/proxal.css');
    const fonts = [...css.matchAll(/url\((fonts\/[^)]+)\)/g)].map(m => `/design/${m[1]}`);
    expect(fonts).toHaveLength(2);
    for (const url of [...links, ...fonts]) expect(await get(url), url).toContain('200 OK');
  });

  it.each(['/token.js', '/../package.json', '/design/../token.js', '/%2e%2e/package.json', '/constructor', '/design/', '//'])('has no %s', async (url) => {
    expect(await get(url)).toContain('404 Not Found');
  });
});

describe('signing in', () => {
  it('trades a code for a key once, however it was typed', async () => {
    const code = dashboard.issueCode();
    const { hello } = open({ code: ` ${code.toLowerCase().replace('-', ' ')}` });
    const { key } = await hello;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await open({ code }).closed).toBe(4401);
    expect(await open({ key }).hello).toMatchObject({ type: 'hello', icons: { x: 'beds' } });
  });

  it.each([
    '', 'not json', 'null', '[]', '{}', { code: '' }, { key: '' }, { key: null, code: 5 }, { key: ['x'] },
    { key: 'wrong' }, { key: 'a'.repeat(64) }, { code: 'AAAAAAAA' },
  ])('refuses %j and sends nothing', async (first) => {
    dashboard.issueCode();
    dashboard.push({ type: 'log', level: 'INFO', message: 'secret' });
    const { closed, got } = open(first);
    expect(await closed).toBe(4401);
    expect(got).toEqual([]);
  });

  it('hangs up on a page that never signs in, and sends it nothing', async () => {
    const { closed, got, ws } = open(undefined);
    await new Promise(resolve => ws.on('open', resolve));
    dashboard.push({ type: 'log', level: 'INFO', message: 'secret' });
    expect(await closed).toBe(4401);
    expect(got).toEqual([]);
  });

  it('does not take a key from the address', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${rig.port}/stream?key=${await signIn()}`);
    expect(await new Promise(resolve => ws.on('close', resolve))).toBe(4401);
  });

  it('gives up a code after five wrong ones', async () => {
    const code = dashboard.issueCode();
    for (let i = 0; i < 5; i++) await open({ code: 'AAAAAAAA' }).closed;
    expect(await open({ code }).closed).toBe(4401);
  });

  it('gives up a code after five minutes', async () => {
    const code = dashboard.issueCode();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 });
    expect(await open({ code }).closed).toBe(4401);
  });

  it('refuses the page of another website', async () => {
    const key = await signIn();
    const outcome = (origin: string) => new Promise((resolve) => {
      const { ws } = open({ key }, { origin });
      ws.on('open', () => resolve('open'));
      ws.on('error', e => resolve(e.message));
    });
    expect(await outcome('http://evil.example')).toContain('401');
    expect(await outcome('null')).toContain('401');
    expect(await outcome(`http://127.0.0.1:${rig.port}`)).toBe('open');
  });

  it('keeps browsers signed in over a restart, until they are signed out', async () => {
    const key = await signIn();
    expect(fs.statSync(path.join(dir, 'sub', 'key')).mode & 0o777).toBe(0o600);
    expect((create() as unknown as { keys: string[] }).keys).toEqual([key]);

    const page = open({ key });
    await page.hello;
    dashboard.signOut();
    expect(await page.closed).toBe(4401);
    expect(await open({ key }).closed).toBe(4401);
  });
});

describe('several accounts', () => {
  it('lets the browsers of an older version stay signed in, whichever account they belonged to', async () => {
    const keys = ['a'.repeat(64), 'b'.repeat(64)];
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'key'), JSON.stringify({ Demo: keys[0], Other: keys[1], broken: 5 }));
    (dashboard as unknown as { keys: string[] }).keys = (create() as unknown as { keys: string[] }).keys;
    for (const key of keys) expect(await open({ key }).hello).toMatchObject({ type: 'hello' });
  });

  it('shows a browser what happened with every account', async () => {
    const page = open({ key: await signIn() });
    await page.hello;
    dashboard.push({ type: 'chat', direction: 's2c', message: 'one' });
    dashboard.push({ type: 'disconnect', reason: 'bye' });
    dashboard.push({ type: 'connect', clientAddress: 'x' });
    dashboard.push({ type: 'chat', direction: 's2c', message: 'two' });
    await vi.waitFor(() => expect(page.got.filter(m => m.type === 'chat').map(m => m['message'])).toEqual(['one', 'two']));
  });
});

describe('plugins', () => {
  const plugins = {
    list: vi.fn(() => [{ id: 'demo', enabled: false }]), setEnabled: vi.fn(), changeSettings: vi.fn(),
    reload: vi.fn(async () => {}), tabAction: vi.fn(),
    tabFile: vi.fn((id: string, name: string) => (id === 'demo' && name === 'tab.js' ? path.join(dir, 'tab.js') : null)),
  } satisfies DashboardPlugins;
  const store = { list: vi.fn(async () => [{ id: 'far' }]), install: vi.fn(async () => {}), remove: vi.fn(async () => {}) } satisfies DashboardStore;
  beforeEach(() => {
    vi.clearAllMocks();
    dashboard.plugins = plugins;
    dashboard.store = store;
  });

  it('are there from the start, and are sent again once they changed', async () => {
    const page = open({ key: await signIn() });
    expect(await page.hello).toMatchObject({ plugins: [{ id: 'demo', enabled: false }], tabs: {} });
    plugins.list.mockReturnValueOnce([{ id: 'demo', enabled: true }]);
    dashboard.pluginsChanged();
    dashboard.pluginsChanged();
    await vi.waitFor(() => expect(page.got[1]).toMatchObject({ type: 'plugins', plugins: [{ enabled: true }] }));
    await wait(30);
    expect(page.got).toHaveLength(2);
  });

  it('do what the page asks, and it hears what went wrong', async () => {
    const page = open({ key: await signIn() });
    await page.hello;
    const ask = async (request: object) => {
      page.ws.send(JSON.stringify({ ...request, n: 7 }));
      const before = page.got.length;
      await vi.waitFor(() => expect(page.got.length).toBeGreaterThan(before));
      return page.got.at(-1);
    };
    expect(await ask({ do: 'switch', id: 'demo', on: true })).toEqual({ type: 'done', n: 7, error: null });
    expect(plugins.setEnabled).toHaveBeenCalledWith('demo', true);
    expect(await ask({ do: 'servers', id: 'demo', values: { servers: ['*'] } })).toMatchObject({ error: expect.stringContaining('does not know how') });
    await ask({ do: 'tab', id: 'demo', values: 'hi' });
    expect(plugins.tabAction).toHaveBeenCalledWith('demo', 'hi');

    plugins.changeSettings.mockImplementationOnce(() => { throw new Error('Names has to be a number'); });
    expect(await ask({ do: 'settings', id: 'demo', values: { names: 'x' } })).toMatchObject({ error: 'Names has to be a number' });
    expect(await ask({ do: 'nonsense', id: 'demo' })).toMatchObject({ error: expect.any(String) });
  });

  it('come from the store and go again, for a page that is signed in', async () => {
    const page = open({ key: await signIn() });
    await page.hello;
    page.ws.send(JSON.stringify({ do: 'store', id: '', n: 1 }));
    await vi.waitFor(() => expect(page.got.slice(1)).toEqual([{ type: 'store', plugins: [{ id: 'far' }] }, { type: 'done', n: 1, error: null }]));
    store.install.mockRejectedValueOnce(new Error('no room'));
    page.ws.send(JSON.stringify({ do: 'install', id: 'far', values: '1.0.0', n: 2 }));
    await vi.waitFor(() => expect(page.got.at(-1)).toEqual({ type: 'done', n: 2, error: 'no room' }));
    expect(store.install).toHaveBeenCalledWith('far', '1.0.0');
    page.ws.send(JSON.stringify({ do: 'remove', id: 'far', n: 3 }));
    await vi.waitFor(() => expect(store.remove).toHaveBeenCalledWith('far'));

    const stranger = open({ do: 'install', id: 'far', values: '1.0.0' });
    expect(await stranger.closed).toBe(4401);
    expect(store.install).toHaveBeenCalledTimes(1);
  });

  it('are out of reach for a page from the moment it is signed out', async () => {
    const page = open({ key: await signIn() });
    await page.hello;
    page.ws.send(JSON.stringify({ do: 'switch', id: 'demo', on: true, n: 1 }));
    dashboard.signOut();
    expect(await page.closed).toBe(4401);
    expect(plugins.setEnabled).not.toHaveBeenCalled();
  });

  it('are out of reach for a page that is not signed in', async () => {
    const page = open({ do: 'switch', id: 'demo', on: true });
    expect(await page.closed).toBe(4401);
    expect(plugins.setEnabled).not.toHaveBeenCalled();
  });

  it('have a tab with data of its own', async () => {
    fs.writeFileSync(path.join(dir, 'tab.js'), 'export default 1');
    expect(await get('/plugins/demo/tab.js?5')).toMatch(/200 OK[^]*text\/javascript[^]*export default 1/);
    for (const url of ['/plugins/demo/tab.css', '/plugins/demo/index.js', '/plugins/../demo/tab.js']) expect(await get(url)).toContain('404');

    dashboard.showTab('demo', { a: 1 });
    const page = open({ key: await signIn() });
    expect((await page.hello)['tabs']).toEqual({ demo: { a: 1 } });
    dashboard.showTab('demo', { a: 1 });
    dashboard.showTab('demo', { a: 2 });
    await vi.waitFor(() => expect(page.got[1]).toEqual({ type: 'tab', id: 'demo', data: { a: 2 } }));
  });
});

describe('events', () => {
  it('sends what happened before and what happens now', async () => {
    dashboard.push({ type: 'chat', direction: 's2c', message: '§aold' });
    const page = open({ key: await signIn() });
    expect((await page.hello)['history']).toMatchObject([{ type: 'chat', message: '§aold', time: expect.any(Number) }]);
    dashboard.push({ type: 'log', level: 'WARN', message: 'new' });
    await vi.waitFor(() => expect(page.got[1]).toMatchObject({ type: 'log', level: 'WARN', message: 'new' }));
  });

  it('forgets the oldest lines, and a busy log does not push out the chat', async () => {
    dashboard.push({ type: 'chat', direction: 's2c', message: 'hi' });
    for (let i = 0; i < 510; i++) dashboard.push({ type: 'log', level: 'INFO', message: String(i) });
    const history = (await open({ key: await signIn() }).hello)['history'] as Message[];
    expect(history).toHaveLength(501);
    expect(history[1]!['message']).toBe('10');
  });

  it('shows a Microsoft code only while it is needed', async () => {
    const key = await signIn();
    dashboard.push({ type: 'authRequired', userCode: 'MSCODE', verificationUri: 'https://x' });
    expect(await open({ key }).hello).toMatchObject({ signIn: { code: 'MSCODE' }, history: [] });
    dashboard.push({ type: 'authComplete', username: 'Demo' });
    expect(JSON.stringify(await open({ key }).hello)).not.toContain('MSCODE');
  });

  it('stays open past the deadline for web requests', async () => {
    const page = open({ key: await signIn() });
    await page.hello;
    await wait(500);
    dashboard.push({ type: 'disconnect', reason: 'bye' });
    await vi.waitFor(() => expect(page.got.at(-1)).toMatchObject({ type: 'disconnect', reason: 'bye' }));
  });
});
