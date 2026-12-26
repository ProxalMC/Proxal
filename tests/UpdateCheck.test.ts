import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UpdateCheck } from '../src/core/UpdateCheck';
import { JsonResult } from '../src/utils/http';
import { ProxyEvent } from '../src/types/events';
import { FakeServer, Player, ProxyRig, until, wait } from './helpers/proxy';

const LIST = 'https://ghcr.io/v2/someone/proxal/tags/list?n=1000';
const SPAWNED = { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, onGround: true };

let tags: unknown;
let status: number;
let requests: Array<{ url: string; auth: string | undefined }>;
let logged: string[];

beforeEach(() => {
  tags = [];
  status = 200;
  requests = [];
  logged = [];
});

/** Answers the way ghcr.io does: a short-lived token first, then the tags for whoever shows it. */
async function registry(url: string, init: RequestInit = {}): Promise<JsonResult> {
  const auth = (init.headers as Record<string, string> | undefined)?.['Authorization'];
  requests.push({ url, auth });
  if (status !== 200) return { status, body: { errors: [{ code: 'DENIED' }] } };
  if (url === LIST) return auth === 'Bearer short-lived' ? { status: 200, body: { tags } } : { status: 401, body: null };
  return { status: 200, body: { token: 'short-lived' } };
}

function create(over: Partial<ConstructorParameters<typeof UpdateCheck>[0]> = {}): UpdateCheck {
  return new UpdateCheck({
    image: 'someone/proxal',
    token: undefined,
    current: '0.9.0',
    fetch: registry,
    sendComponents: () => {},
    log: { info: m => logged.push(m), warn: m => logged.push(m) },
    ...over,
  });
}

describe('finding a newer version', () => {
  it.each([
    ['a newer release', ['0.9.0', '0.9.1'], '0.9.1'],
    ['number by number, not letter by letter', ['0.10.0', '0.9.5'], '0.10.0'],
    ['nothing while up to date', ['0.8.0', '0.9.0'], null],
    ['nothing in tags that are no release', ['edge', 'latest', '1.0.0-beta', '2', 'v3.0.0'], null],
    ['nothing in an answer that makes no sense', { no: 'list' }, null],
  ])('%s', async (_, available, newer) => {
    tags = available;
    const check = create();
    await check.check();
    expect(check.newer).toBe(newer);
  });

  it('asks without a login unless it was given a token', async () => {
    await create().check();
    expect(requests.map(r => r.auth)).toEqual([undefined, 'Bearer short-lived']);

    requests = [];
    await create({ token: 'secret' }).check();
    expect(requests[0]!.auth).toBe(`Basic ${Buffer.from('someone:secret').toString('base64')}`);
    expect(requests[1]!.auth).toBe('Bearer short-lived');
  });

  it('names the missing token when a private image is refused', async () => {
    status = 403;
    await create().check();
    expect(logged.join()).toContain('PROXAL_GITHUB_TOKEN');
  });

  it('survives having no network, and keeps what it knew', async () => {
    tags = ['1.0.0'];
    let offline = false;
    const check = create({ fetch: (url, init) => (offline ? Promise.reject(new Error('offline')) : registry(url, init)) });
    await check.check();
    offline = true;
    await check.check();
    expect(logged.join()).toContain('offline');
    expect(check.newer).toBe('1.0.0');
  });
});

describe('telling the player', () => {
  let rig: ProxyRig;
  let a: FakeServer;
  let check: UpdateCheck;

  beforeEach(async () => {
    rig = new ProxyRig();
    a = (await rig.start())['a']!;
    check = create({
      sendComponents: components => rig.proxy.sendToClient('chat', { message: JSON.stringify(components), position: 0 }),
    });
    check.subscribe(rig.bus);
    rig.proxy.on('proxyEvent', (e: ProxyEvent) => { if (e.type === 'connect') check.connected(); });
  });
  afterEach(() => rig.stop());

  const notices = (player: Player) => player.got
    .filter(p => p.name === 'chat').map(p => String(p.data['message'])).filter(m => m.includes('docker compose'));

  async function place(player: Player): Promise<void> {
    const before = player.got.filter(p => p.name === 'position').length;
    a.latest.write('position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0 });
    await until(() => player.got.filter(p => p.name === 'position').length > before);
    player.write('position_look', SPAWNED);
  }

  it('waits until they are in the world, says it once, and again after the next login', async () => {
    tags = ['1.0.0'];
    await check.check();
    const player = await rig.joinGame();
    player.write('position_look', SPAWNED);
    await wait(30);
    expect(notices(player)).toHaveLength(0);

    await place(player);
    await until(() => notices(player).length > 0);
    await place(player);
    await wait(30);
    expect(notices(player)).toHaveLength(1);
    expect(notices(player)[0]).toContain('1.0.0');

    const again = await rig.joinGame();
    await place(again);
    await until(() => notices(again).length === 1);
  });

  it('stays quiet while up to date', async () => {
    tags = ['0.9.0'];
    await check.check();
    const player = await rig.joinGame();
    await place(player);
    await wait(50);
    expect(notices(player)).toHaveLength(0);
  });
});
