import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { CoreRig, chatOf } from './helpers/core';
import { until, wait } from './helpers/proxy';
import { typeAs } from './helpers/versions';

/** The example of the docs, in the folder for a player's own plugins, with Proxal as it is. */
let rig: CoreRig;
beforeEach(() => {
  rig = new CoreRig();
  fs.cpSync(path.join(__dirname, '..', 'examples'), rig.own, { recursive: true });
});
afterEach(() => rig.stop());

it.each(['1.8.9', '1.21.4', '26.4'])('does what it says on %s', async (version) => {
  rig.version = version;
  const { plugins, dashboard } = await rig.start({});
  expect(rig.plugins()['hello-plugin']).toMatchObject({ bundled: false, status: 'off', reason: null });
  plugins.setEnabled('hello-plugin', true);
  plugins.changeSettings('hello-plugin', { greeting: 'Hi' });

  const player = await rig.join();
  await until(() => chatOf(player).includes('Hi, Tester!'));
  typeAs(version, player, '/proxal hello Alice');
  await until(() => chatOf(player).includes('Hi, Alice!'));

  const shown = () => (dashboard as unknown as { tabs: Map<string, unknown> }).tabs.get('hello-plugin');
  rig.servers.hypixel.say('Bob: hello everyone');
  await until(() => (shown() as { heard: number }).heard === 1);
  plugins.tabAction('hello-plugin', 'reset');
  expect(shown()).toEqual({ heard: 0 });
  expect(plugins.tabFile('hello-plugin', 'tab.js')).toBe(path.join(rig.own, 'hello-plugin', 'dashboard', 'tab.js'));

  plugins.setEnabled('hello-plugin', false);
  expect(plugins.tracesOf('hello-plugin')).toBe(0);
  expect(shown()).toBeUndefined();
  await wait(50);
  expect(rig.servers.hypixel.chats()).toEqual([]);
  expect(rig.plugins()['hello-plugin']!['errors']).toEqual([]);
});
