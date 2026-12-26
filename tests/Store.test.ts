import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import type { DashboardStore } from '../src/ws/Dashboard';
import { CoreRig } from './helpers/core';
import { FakeGitHub } from './helpers/github';
import { until, wait } from './helpers/proxy';

let rig: CoreRig;
let github: FakeGitHub;
let store: DashboardStore;
/** What ran, as the plugins note it down themselves. */
const ran = (globalThis as unknown as { ran: string[] });

const says = (text: string): string => `onEnable() { globalThis.ran.push('${text}'); } onDisable() { globalThis.ran.push('${text} off'); }`;
const file = (name: string): string => path.join(rig.own, name);
const read = (name: string): string => fs.readFileSync(file(name), 'utf8');
const mine = (id = 'far'): Record<string, unknown> | undefined => rig.plugins()[id];

beforeEach(async () => {
  ran.ran = [];
  rig = new CoreRig();
  github = new FakeGitHub();
  github.plugin('far', { name: 'Far', permissions: ['packets:read'] }, says('one'), { 'dashboard/tab.css': 'a', 'gone.js': '1' });
  rig.plugin('built-in', {}, says('built-in'), {}, rig.bundled);
  rig.plugin('own', {}, says('own'));
  vi.stubGlobal('fetch', github.fetch);
  await rig.start();
  store = rig.core.dashboard.store!;
});
afterEach(async () => {
  await rig.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
/** After this the store looks again. */
function later(): void {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
}

it('installs a plugin, updates it and takes it away again', async () => {
  expect(await store.list()).toEqual([expect.objectContaining({
    id: 'far', name: 'Far', version: '1.0.0', problem: null, permissions: ['See packets'], code: 'https://github.com/ProxalMC/community-plugins/tree/c0/far',
  })]);
  await rig.join();
  await store.install('far', '1.0.0');
  expect(mine()).toMatchObject({ status: 'off', fromStore: true, version: '1.0.0' });
  expect(read('far/dashboard/tab.css')).toBe('a');
  expect(ran.ran).toEqual([]);

  rig.core.plugins.setEnabled('far', true);
  expect(ran.ran).toEqual(['one']);
  github.plugin('far', { name: 'Far', version: '1.1.0' }, says('two'));
  later();
  expect(await store.list()).toMatchObject([{ version: '1.1.0' }]);
  await store.install('far', '1.1.0');
  expect(mine()).toMatchObject({ status: 'active', version: '1.1.0' });
  expect(ran.ran).toEqual(['one', 'one off', 'two']);
  expect(fs.existsSync(file('far/gone.js'))).toBe(false);

  await store.remove('far');
  expect(mine()).toBeUndefined();
  expect(ran.ran.at(-1)).toBe('two off');
  expect(fs.readdirSync(rig.own)).toEqual(['own']);
  // It was on when it went, and still does not start by itself.
  await store.install('far', '1.1.0');
  expect(mine()).toMatchObject({ status: 'off' });
});

it('starts nothing by itself after the folder was deleted by hand', async () => {
  await store.list();
  await store.install('far', '1.0.0');
  rig.core.plugins.setEnabled('far', true);
  fs.rmSync(file('far'), { recursive: true });
  await rig.core.plugins.reload('far').catch(() => {});
  await store.install('far', '1.0.0');
  expect(mine()).toMatchObject({ enabled: false });
});

it('starts a plugin once for each version, although its folder is watched', async () => {
  rig.core.plugins.watch();
  await rig.join();
  await wait(200);
  await store.list();
  await store.install('far', '1.0.0');
  rig.core.plugins.setEnabled('far', true);
  await wait(900);
  expect(ran.ran).toEqual(['one']);
  await store.remove('far');
  await wait(900);
  expect(rig.logged.filter(line => /^error|Reloading/.test(line))).toEqual([]);

  rig.plugin('fresh', {}, says('fresh'));
  await until(() => mine('fresh') !== undefined);
});

it('leaves what is there alone when a download fails', async () => {
  await store.list();
  await store.install('far', '1.0.0');
  github.plugin('far', { version: '1.1.0' }, says('two'));
  later();
  await store.list();
  for (const [answer, problem] of [
    [() => new Response('', { status: 500 }), 'answered with 500'],
    [() => new Response('something else'), 'did not arrive the way it is in the store'],
    [() => { throw new TypeError('fetch failed'); }, 'GitHub could not be reached: fetch failed'],
  ] as const) {
    github.answer = url => (url.endsWith('/index.js') ? answer() : null);
    await expect(store.install('far', '1.1.0')).rejects.toThrow(problem);
    expect(mine()).toMatchObject({ version: '1.0.0' });
    expect(read('far/index.js')).toContain('one');
    expect(fs.readdirSync(rig.own).sort()).toEqual(['far', 'own']);
  }
});

it.each([
  ['a way out of its folder', { path: 'far/../../out.js' }, 'does not belong'],
  ['a hidden file', { path: 'far/.store' }, 'does not belong'],
  ['a link', { mode: '120000' }, 'does not belong'],
  ['another repository', { mode: '160000', type: 'commit' }, 'does not belong'],
  ['a huge file', { size: 2 ** 21 }, 'larger than 1 MB'],
])('refuses a plugin with %s', async (_what, change, problem) => {
  github.tree = entries => [...entries, { path: 'far/x.js', mode: '100644', type: 'blob', sha: 'x', size: 1, ...change }];
  await store.list();
  await expect(store.install('far', '1.0.0')).rejects.toThrow(problem);
  expect(fs.readdirSync(rig.own)).toEqual(['own']);
});

it('touches no plugin that is not its own', async () => {
  github.plugin('own', {}, says('theirs'));
  github.plugin('built-in', {}, says('theirs'));
  await store.list();
  for (const id of ['own', 'built-in']) {
    await expect(store.install(id, '1.0.0')).rejects.toThrow('not from the store');
    await expect(store.remove(id)).rejects.toThrow('not from the store');
  }
  await expect(store.remove('../own')).rejects.toThrow('not from the store');
  expect(read('own/index.js')).toContain("'own'");
  expect(mine('own')).toMatchObject({ fromStore: false });
});

it('installs only the version that was shown, and one at a time', async () => {
  await store.list();
  await expect(store.install('far', '0.9.0')).rejects.toThrow('changed in the meantime');
  await expect(store.install('nope', '1.0.0')).rejects.toThrow('There is no nope');
  const first = store.install('far', '1.0.0');
  await expect(store.install('far', '1.0.0')).rejects.toThrow('already');
  await first;
});

it('does not install what was taken out while the page was open', async () => {
  await store.list();
  github.files = {};
  later();
  await expect(store.install('far', '1.0.0')).rejects.toThrow('There is no far');
  expect(fs.readdirSync(rig.own)).toEqual(['own']);
});

it('says what a plugin still needs, and is fine once that is there', async () => {
  github.plugin('more', { dependencies: ['far'] }, says('more'));
  await store.list();
  await store.install('more', '1.0.0');
  expect(mine('more')).toMatchObject({ status: 'broken', version: '1.0.0', reason: expect.stringContaining('needs the plugin far') });
  await store.install('far', '1.0.0');
  expect(mine('more')).toMatchObject({ status: 'off' });
});

it('shows plugins this Proxal is too old for, but does not install them', async () => {
  github.plugin('next', { apiVersion: 2 }, '');
  expect(await store.list()).toMatchObject([{ id: 'far' }, { id: 'next', problem: expect.stringContaining('plugin API 2') }]);
  await expect(store.install('next', undefined)).rejects.toThrow('cannot be installed');
});

it('is empty without plugins, asks GitHub once, and says what is wrong with it', async () => {
  github.files = {};
  expect(await store.list()).toEqual([]);
  await store.list();
  expect(github.requests).toHaveLength(2);
  later();
  github.answer = () => new Response('{}', { status: 403 });
  await expect(store.list()).rejects.toThrow('Try again in an hour');
  github.answer = () => { throw new TypeError('fetch failed'); };
  await expect(store.list()).rejects.toThrow('GitHub could not be reached');
});
