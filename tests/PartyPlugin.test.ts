import { afterEach, beforeEach, expect, it } from 'vitest';
import { CoreRig, chatOf } from './helpers/core';
import { PLUGINS } from './helpers/plugin';
import { Player, until, wait } from './helpers/proxy';

let rig: CoreRig;
let player: Player;
beforeEach(() => { rig = new CoreRig(); });
afterEach(() => rig.stop());

/** Types a line, and says what of it the server got to see. */
async function type(message: string): Promise<unknown[]> {
  const before = rig.servers.hypixel.chats().length;
  player.write('chat', { message });
  await wait(60);
  return rig.servers.hypixel.chats().slice(before);
}
const start = async (config: object = {}): Promise<void> => {
  await rig.start({ party: {}, ...config }, PLUGINS);
  player = await rig.join();
};

it('/accept takes the last invite once, or that of a player', async () => {
  await start();
  expect(await type('/accept')).toEqual([]);
  expect(chatOf(player)).toContain('No party invite to accept');

  rig.servers.hypixel.say('[MVP+] Alice has invited you to join their party!');
  await until(() => chatOf(player).includes('Alice has invited you'));
  expect(await type('/ACCEPT')).toEqual(['/party accept Alice']);
  expect(await type('/accept')).toEqual([]);
  expect(await type('/accept Bob')).toEqual(['/party accept Bob']);
  expect(await type('/proxal party accept Carol')).toEqual(['/party accept Carol']);
  expect(await type('/acceptrules')).toEqual(['/acceptrules']);
});

it('/accept goes to the server when it is switched off, on its own or with the plugin', async () => {
  await start({ party: { acceptCommand: false } });
  expect(await type('/accept')).toEqual(['/accept']);
  rig.core.plugins.changeSettings('party', { acceptCommand: true });
  expect(await type('/accept')).toEqual([]);
  rig.core.plugins.setEnabled('party', false);
  expect(await type('/accept')).toEqual(['/accept']);
});

it('an alias of the same name wins over /accept', async () => {
  await start({ aliases: [{ name: 'accept', command: '/party accept' }] });
  expect(await type('/accept')).toEqual(['/party accept']);
});

it('follows a party into its chat, unless that was switched off', async () => {
  await start({ party: { inviteStats: false } });
  const { hypixel } = rig.servers;
  hypixel.say('You have joined [MVP+] Alice\'s party!');
  await until(() => hypixel.chats().includes('/chat p'));
  hypixel.say('You left the party.');
  await until(() => hypixel.chats().includes('/chat a'));

  await type('/proxal party off');
  expect(rig.plugins()['party']).toMatchObject({ status: 'active' });
  hypixel.say('You have joined [MVP+] Alice\'s party!');
  await wait(60);
  expect(hypixel.chats()).toEqual(['/chat p', '/chat a']);
});
