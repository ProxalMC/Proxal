import { describe, it, expect, beforeEach } from 'vitest';
import { PacketBus } from '../src/core/PacketBus';
import { AnticheatEngine } from '../plugins/anticheat/AnticheatEngine';
import { AlertManager } from '../plugins/anticheat/AlertManager';
import { defaultsOf } from './helpers/plugin';
import { AnticheatConfig } from '../plugins/anticheat/types';
import { TeamState } from '../src/types/state';
import { MC_VERSION } from '../src/constants';

const minecraftData = require('minecraft-data')(MC_VERSION) as {
  protocol: Record<string, Record<string, { types: Record<string, unknown> }>>;
};

type Container = [string, Array<{ name?: string }>];

function fieldsOf(direction: 'toClient' | 'toServer', packet: string): string[] | null {
  const types = minecraftData.protocol.play[direction].types as Record<string, Container>;
  const schema = types[`packet_${packet}`];
  if (!schema) return null;
  return schema[1].map(f => f.name).filter((n): n is string => typeof n === 'string');
}

let engine: AnticheatEngine;

beforeEach(() => {
  const cfg = defaultsOf<AnticheatConfig>('anticheat');
  const alerts = new AlertManager(
    { sendToClient: () => {}, sendToServer: () => {} },
    () => cfg,
    '§7[Proxal]',
    () => new Map<string, TeamState>(),
  );
  engine = new AnticheatEngine({
    getConfig: () => cfg,
    alerts,
    log: { error: () => {} },
    getBlock: () => null,
  });
  engine.subscribe(new PacketBus(false));
});

describe(`anticheat packet schema (${MC_VERSION})`, () => {
  it('every s2c packet it subscribes to exists in the protocol', () => {
    const missing = [...engine.subscribedPackets.s2c].filter(n => fieldsOf('toClient', n) === null);
    expect(missing).toEqual([]);
  });

  it('every c2s packet it subscribes to exists in the protocol', () => {
    const missing = [...engine.subscribedPackets.c2s].filter(n => fieldsOf('toServer', n) === null);
    expect(missing).toEqual([]);
  });

  it('reads fields that actually exist on the packets it depends on', () => {
    const expectations: Array<[('toClient' | 'toServer'), string, string[]]> = [
      ['toClient', 'named_entity_spawn', ['entityId', 'playerUUID', 'x', 'y', 'z', 'yaw', 'pitch']],
      ['toClient', 'rel_entity_move', ['entityId', 'dX', 'dY', 'dZ', 'onGround']],
      ['toClient', 'entity_move_look', ['entityId', 'dX', 'dY', 'dZ', 'yaw', 'pitch', 'onGround']],
      ['toClient', 'entity_look', ['entityId', 'yaw', 'pitch', 'onGround']],
      ['toClient', 'entity_teleport', ['entityId', 'x', 'y', 'z', 'yaw', 'pitch', 'onGround']],
      ['toClient', 'entity_destroy', ['entityIds']],
      ['toClient', 'animation', ['entityId', 'animation']],
      ['toClient', 'player_info', ['action', 'data']],
      ['toServer', 'position_look', ['x', 'y', 'z', 'yaw', 'pitch', 'onGround']],
      ['toServer', 'block_place', ['location', 'direction']],
    ];

    for (const [direction, packet, needed] of expectations) {
      const actual = fieldsOf(direction, packet);
      expect(actual, `${packet} missing from protocol`).not.toBeNull();
      for (const field of needed) {
        expect(actual, `${packet}.${field}`).toContain(field);
      }
    }
  });

  it('player_info entries key the player by lowercase "uuid"', () => {
    const types = minecraftData.protocol.play.toClient.types as Record<string, Container>;
    const raw = JSON.stringify(types.packet_player_info);
    expect(raw).toContain('"name":"uuid"');
    expect(raw).not.toContain('"name":"UUID"');
  });

  it('player_info action is a string mapper, not a raw number', () => {
    const types = minecraftData.protocol.play.toClient.types as Record<string, Container>;
    const raw = JSON.stringify(types.packet_player_info);
    expect(raw).toContain('add_player');
    expect(raw).toContain('remove_player');
  });
});
