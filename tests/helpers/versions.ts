import { beforeEach, describe, expect, it } from 'vitest';
import { Player, ProxyRig, texts, until, wait } from './proxy';

const minecraftData = require('minecraft-data');

const since = (version: string, first: string): boolean => minecraftData(version).isNewerOrEqualTo(first);

/** The way a client of that version sends what was typed. */
export function typeAs(version: string, player: Player, text: string): void {
  const signature = { timestamp: BigInt(Date.now()), salt: 1n, signedPreview: false, previousMessages: [], acknowledged: Buffer.alloc(3), offset: 0, messageCount: 0, checksum: 0 };
  if (!since(version, '1.19')) player.write('chat', { message: text });
  else if (text.startsWith('/')) player.write('chat_command', { command: text.slice(1), argumentSignatures: [], ...signature });
  else player.write('chat_message', { message: text, signature: version === '1.19' || version === '1.19.2' ? Buffer.alloc(0) : undefined, ...signature });
}

export function type(rig: ProxyRig, player: Player, text: string): void {
  typeAs(rig.version, player, text);
}

/** What has to work on every version. In parts, because each version takes a while to load. */
export function playsOn(versions: string[], current: () => ProxyRig): void {
  describe.each(versions)('Minecraft %s', (version) => {
    let rig: ProxyRig;
    beforeEach(() => {
      rig = current();
      rig.version = version;
    });

    it('chats both ways, and everyone in Proxal sees it as chat', async () => {
      const { a } = await rig.start();
      const seen: unknown[] = [];
      for (const direction of ['s2c', 'c2s'] as const) {
        rig.bus.on(direction, 'chat', (event) => {
          seen.push([direction, event.data['message']]);
          if (String(event.data['message']).includes('secret')) event.cancel();
          if (event.data['message'] === '/short') event.data['message'] = '/long';
          if (event.data['message'] === '{"text":"old"}') event.data['message'] = '{"text":"new"}';
        });
      }
      const player = await rig.joinGame();
      expect(rig.proxy.getEnvironment()?.version).toBe(version === '1.9.4' || version === '1.8.9' ? version : minecraftData(version).version.minecraftVersion);
      a!.say('hello');
      a!.say('secret');
      a!.say('old');
      await until(() => texts(player).length === 2);
      expect(texts(player)).toEqual(['hello', 'new']);

      type(rig, player, 'hi');
      type(rig, player, '/secret');
      type(rig, player, '/short');
      await until(() => a!.chats().length === 2);
      expect(a!.chats()).toEqual(['hi', '/long']);
      expect(seen).toEqual([['s2c', '{"text":"hello"}'], ['s2c', '{"text":"secret"}'], ['s2c', '{"text":"old"}'], ['c2s', 'hi'], ['c2s', '/secret'], ['c2s', '/short']]);
      expect(rig.errors).toEqual([]);
    });

    it('says something itself, to both sides', async () => {
      const { a } = await rig.start();
      const player = await rig.joinGame();
      rig.proxy.sendToClient('chat', { message: '{"text":"line"}', position: 0 });
      rig.proxy.sendToClient('chat', { message: '{"text":"bar"}', position: 2 });
      rig.proxy.sendToClient('title', { action: 0, text: '{"text":"big"}' });
      rig.proxy.sendToClient('title', { action: 1, text: '{"text":"small"}' });
      rig.proxy.sendToServer('chat', { message: '/lobby' });
      await until(() => a!.chats().length === 1 && player.got.some(p => JSON.stringify(p.data).includes('small')));
      expect(texts(player)).toEqual(['line', 'bar']);
      expect(a!.chats()).toEqual(['/lobby']);
      expect(rig.errors).toEqual([]);
    });

    it('answers the keep-alive of the server once', async () => {
      const { a } = await rig.start();
      await rig.joinGame();
      a!.latest.write('keep_alive', { keepAliveId: /^1\.(8|9|10|11)/.test(version) ? 5 : [1, 5] });
      await until(() => a!.received.some(p => p.name === 'keep_alive'));
      await wait(20);
      expect(a!.received.filter(p => p.name === 'keep_alive')).toHaveLength(1);
    });

    it('starts the client over in the world of the next server', async () => {
      const { a, b } = await rig.start();
      const player = await rig.joinGame();
      expect(player.got.filter(p => p.name === 'respawn')).toHaveLength(0);
      const uuid = '11111111-2222-3333-4444-555555555555';
      const modern = since(version, '1.19.3');
      const configures = minecraftData(version).supportFeature('hasConfigurationState');
      a!.latest.write('player_info', modern
        ? { action: { add_player: true, update_latency: true }, data: [{ uuid, player: { name: 'Steve', properties: [] }, latency: 7 }] }
        : { action: 'add_player', data: [{ uuid, name: 'Steve', properties: [], gamemode: 0, ping: 7 }] });
      if (version !== '1.8.9') a!.latest.write('boss_bar', { entityUUID: uuid, action: 0, title: rig.proxy.dialect.text('{"text":"Dragon"}'), health: 1, color: 0, dividers: 0, flags: 0 });
      await until(() => rig.tracker.state.tabList.size === 1);
      expect(rig.tracker.state.tabList.get(uuid)).toMatchObject({ name: 'Steve', ping: 7 });
      a!.say('there');
      await until(() => texts(player).includes('there'));

      await rig.switcher.switchTo('b');
      b!.say('arrived');
      await until(() => texts(player).includes('arrived'));
      const names = player.got.map(p => p.name).filter(name => ['login', 'respawn', 'player_remove', 'boss_bar', 'start_configuration', 'finish_configuration'].includes(name));
      const respawns = configures ? [] : !since(version, '1.16') ? ['respawn', 'respawn'] : ['respawn'];
      expect(names).toEqual(version === '1.8.9'
        ? ['login', ...respawns, 'login']
        : [
          ...(configures ? ['finish_configuration'] : []), 'login', 'boss_bar', ...(modern ? ['player_remove'] : []), 'boss_bar',
          ...(configures ? ['start_configuration', 'finish_configuration'] : []), 'login', ...respawns,
        ]);
      type(rig, player, 'over here');
      await until(() => b!.chats().length === 1);
      expect(a!.chats()).toEqual([]);

      // The same for a connection that was lost.
      if (version !== '1.8.9') {
        const before = player.got.length;
        b!.latest.socket.destroy();
        await until(() => player.got.slice(before).filter(p => p.name === 'login' || p.name === 'respawn').length === 1 + respawns.length);
      }
      expect(rig.errors).toEqual([]);
    });

    it('is told why it cannot stay', async () => {
      await rig.start({ a: undefined, dead: null });
      const player = await rig.joinGame();
      rig.proxy.triggerReauth();
      await until(() => player.kickedWith !== null);
      expect(player.kickedWith).toContain('Reconnect to re-authenticate');
    });
  });
}
