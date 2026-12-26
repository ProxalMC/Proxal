import { beforeEach, describe, expect, it } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { TabName, TabNames } from '../src/core/TabNames';
import type { TabListEntry } from '../src/types/state';

let bus: PacketBus;
let tabList: Map<string, TabListEntry>;
let sent: Array<Array<{ uuid: string; displayName: string | null }>>;
let tab: TabNames;
let names: Record<string, TabName | null>;

/** A packet from the server, with the tracker in front of it as in Proxal. */
async function info(action: string, ...rows: Array<{ uuid: string; name?: string; displayName?: string | null }>) {
  for (const row of rows) {
    const old = tabList.get(row.uuid);
    if (action === 'remove_player') tabList.delete(row.uuid);
    else if (row.name || old) tabList.set(row.uuid, { ...old, uuid: row.uuid, name: row.name ?? old!.name, displayName: row.displayName ?? null } as TabListEntry);
  }
  const event = bus.createEvent('s2c', 'player_info', { action, data: rows.map(row => ({ ...row })) });
  await bus.dispatch(event);
  return event.data.data.map(row => (row.displayName ? JSON.parse(row.displayName) : row.displayName));
}

beforeEach(async () => {
  bus = new PacketBus(false);
  tabList = new Map();
  sent = [];
  names = {};
  tab = new TabNames({ bus, tabList: () => tabList, sendToClient: (_name, data) => { sent.push(data['data'] as never); } });
  tab.add({ owner: 'stats', priority: 0, render: username => names[username] ?? null });
});

describe('names in the tab list', () => {
  it('are written into the packets that bring them, and nobody else is touched', async () => {
    names = { Notch: { name: '§cNotch 5.0' } };
    expect(await info('add_player', { uuid: 'n', name: 'Notch', displayName: null }, { uuid: 's', name: 'Stranger', displayName: '"x"' }))
      .toEqual([{ text: '§cNotch 5.0' }, 'x']);
    expect(await info('update_display_name', { uuid: 'n', displayName: '"new"' })).toEqual([{ text: '§cNotch 5.0' }]);
    expect(sent).toEqual([]);
  });

  it('leave other changes alone', async () => {
    names = { Notch: { name: 'x' } };
    await info('add_player', { uuid: 'n', name: 'Notch' });
    expect(await info('update_latency', { uuid: 'n' })).toEqual([undefined]);
    await bus.dispatch(bus.createEvent('s2c', 'player_info', { action: 'add_player' }));
  });

  it('are painted when they come in later, by name in any case', async () => {
    await info('add_player', { uuid: 'n', name: 'Notch', displayName: null });
    expect(tab.refresh('Notch')).toBe(true);
    expect(sent).toEqual([]);

    names = { Notch: { name: 'late' } };
    expect(tab.refresh('notch')).toBe(true);
    expect(sent).toEqual([[{ uuid: 'n', displayName: '{"text":"late"}' }]]);
    expect(tab.refresh('Ghost')).toBe(false);
  });

  it('go back to what the server last wanted, once', async () => {
    names = { Notch: { name: 'ours' } };
    await info('add_player', { uuid: 'n', name: 'Notch', displayName: '"old"' });
    await info('update_display_name', { uuid: 'n', displayName: '"new"' });
    names = {};
    tab.refresh();
    tab.refresh();
    expect(sent).toEqual([[{ uuid: 'n', displayName: '"new"' }]]);
  });

  it('are not brought back for players who left', async () => {
    names = { Notch: { name: 'ours' } };
    await info('add_player', { uuid: 'n', name: 'Notch' });
    await info('remove_player', { uuid: 'n' });
    tab.remove('stats');
    expect(sent).toEqual([]);
  });
});

describe('names from several plugins', () => {
  beforeEach(() => {
    tab.add({ owner: 'badges', priority: 10, render: username => (username === 'Notch' ? { name: '§7Notch', suffix: '[S]' } : null) });
  });

  it('are put together: the first name, and everything behind it', async () => {
    expect(await info('add_player', { uuid: 'n', name: 'Notch' })).toEqual([{ text: '§7Notch [S]' }]);
    names = { Notch: { name: 'stats' } };
    expect(await info('add_player', { uuid: 'n', name: 'Notch' })).toEqual([{ text: 'stats [S]' }]);
  });

  it('keep the rest when one of them goes', async () => {
    names = { Notch: { name: 'stats' } };
    await info('add_player', { uuid: 'n', name: 'Notch' });
    tab.remove('stats');
    tab.remove('badges');
    expect(sent.map(rows => rows[0]!.displayName)).toEqual(['{"text":"§7Notch [S]"}', null]);
    expect(await info('add_player', { uuid: 'n', name: 'Notch' })).toEqual([undefined]);
  });
});
