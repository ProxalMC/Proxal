/**
 * What the released minecraft-data and minecraft-protocol lack for 26.2 to 26.4.1.
 * Has to be loaded before the first connection, which is when the packets are compiled.
 *
 * The packets are from open pull requests to PrismarineJS/minecraft-data (MIT), with
 * every packet id compared to the reports of Mojang's own data generator:
 * 26.2 is #1219 at 282f19b, 26.3 is #1345 at 312f3ca, 26.4 is #1359 at df944ad.
 * 26.4.1 is 26.4 with one packet changed, as a comparison of the game's classes shows.
 * Once a release brings a version along, its file here is not used any more and can go.
 */
import v26_2 from './protocol/26.2.json';
import v26_3 from './protocol/26.3.json';
import v26_4 from './protocol/26.4.json';

type Read = (buffer: Buffer, offset: number) => { value: unknown; size: number };
type Write = (value: never, buffer: Buffer, offset: number) => number;
type SizeOf = (value: never) => number;
type Compiler = { callType(type: unknown, offset: string): string; wrapCode(code: string): string };

const { pc } = require('minecraft-data/data') as { pc: Record<string, object> };
const { versions, versionsByMinecraftVersion, postNettyVersionsByProtocolVersion } = require('minecraft-data') as {
  versions: { pc: object[] };
  versionsByMinecraftVersion: { pc: Record<string, object> };
  postNettyVersionsByProtocolVersion: { pc: Record<number, object[]> };
};
const types = require('minecraft-protocol/src/datatypes/compiler-minecraft') as Record<'Read' | 'Write' | 'SizeOf', Record<string, unknown>>;
const { types: { varint: [readVarInt, writeVarInt, sizeOfVarInt] }, utils: { PartialReadError } } = require('protodef') as {
  types: { varint: [(buffer: Buffer, offset: number) => { value: number; size: number }, (value: number, buffer: Buffer, offset: number) => number, (value: number) => number] };
  utils: { PartialReadError: new (message: string) => Error };
};

// Game rules are sent as their number in the registry now, and no longer by name.
const { toServer } = v26_4.play;
const gameRule = ['container', [{ name: 'ruleId', type: 'varint' }, { name: 'value', type: 'string' }]];
const v26_4_1 = {
  ...v26_4,
  play: {
    ...v26_4.play,
    toServer: {
      types: {
        ...toServer.types,
        packet_set_game_rule: ['container', [{ name: 'entries', type: ['array', { countType: 'varint', type: gameRule }] }]],
      },
    },
  },
};

// The other versions are in the list of minecraft-data already. Without it, a version is not found by its number.
if (!versionsByMinecraftVersion.pc['26.4.1']) {
  const release = { minecraftVersion: '26.4.1', version: 779, dataVersion: 5141, usesNetty: true, majorVersion: '26.4', releaseType: 'release' };
  versions.pc.unshift(release);
  versionsByMinecraftVersion.pc['26.4.1'] = release;
  postNettyVersionsByProtocolVersion.pc[779] = [release];
}

for (const [name, version, protocol] of [['26.2', 776, v26_2], ['26.3', 777, v26_3], ['26.4', 778, v26_4], ['26.4.1', 779, v26_4_1]] as const) {
  // Blocks, items and the like stay those of 26.1: Proxal only reads packets.
  pc[name] ??= Object.create(pc['26.1']!, {
    protocol: { value: protocol },
    version: { value: { version, minecraftVersion: name, majorVersion: name, releaseType: 'release' } },
  }) as object;
}

function addType(name: string, read: Read, write: Write, sizeOf: SizeOf): void {
  types.Read[name] ??= ['native', read];
  types.Write[name] ??= ['native', write];
  types.SizeOf[name] ??= ['native', sizeOf];
}

interface Step { ticks: number; dX: number; dY: number; dZ: number }
interface Move { onGround: boolean; startImmediately?: boolean; steps: Step[] }

/** How far an entity moved: at once, which counts as no steps, or in steps that take their time. */
function addMove(name: string, hasStart: boolean): void {
  const countOf = ({ steps }: Move): number => (steps.length === 1 && steps[0]!.ticks === 0 ? 0 : steps.length);
  addType(name, (buffer, offset) => {
    const head = readVarInt(buffer, offset);
    const count = head.value >>> 1;
    const move: Move = { onGround: (head.value & 1) === 1, steps: [] };
    let at = offset + head.size;
    if (count > 0 && hasStart) move.startImmediately = buffer[at++] === 1;
    for (let i = 0; i < Math.max(count, 1); i++) {
      let ticks = 0;
      if (count > 0) {
        const { value, size } = readVarInt(buffer, at);
        ticks = value;
        at += size;
      }
      if (at + 6 > buffer.length) throw new PartialReadError(`${name} ends early`);
      move.steps.push({ ticks, dX: buffer.readInt16BE(at), dY: buffer.readInt16BE(at + 2), dZ: buffer.readInt16BE(at + 4) });
      at += 6;
    }
    return { value: move, size: at - offset };
  }, (move: Move, buffer, offset) => {
    const count = countOf(move);
    let at = writeVarInt(count * 2 + (move.onGround ? 1 : 0), buffer, offset);
    if (count > 0 && hasStart) at = buffer.writeUInt8(move.startImmediately ? 1 : 0, at);
    for (const { ticks, dX, dY, dZ } of move.steps) {
      if (count > 0) at = writeVarInt(ticks, buffer, at);
      for (const distance of [dX, dY, dZ]) at = buffer.writeInt16BE(distance, at);
    }
    return at;
  }, (move: Move) => {
    const count = countOf(move);
    const timing = count === 0 ? 0 : move.steps.reduce((sum, { ticks }) => sum + sizeOfVarInt(ticks), hasStart ? 1 : 0);
    return sizeOfVarInt(count * 2 + (move.onGround ? 1 : 0)) + timing + move.steps.length * 6;
  });
}

addMove('entityDelta', false);
addMove('entityDeltaV2', true);
addType('nullableVarInt',
  (buffer, offset) => {
    const { value, size } = readVarInt(buffer, offset);
    return { value: value === 0 ? null : value - 1, size };
  },
  (value: number | null, buffer, offset) => writeVarInt(value === null ? 0 : value + 1, buffer, offset),
  (value: number | null) => sizeOfVarInt(value === null ? 0 : value + 1));

// The one of minecraft-protocol takes the mark for "more to come" out of the packet it reads.
// Proxal passes those very bytes on, so the client lost all but the first piece of equipment.
types.Read['topBitSetTerminatedArray'] = ['parametrizable', (compiler: Compiler, { type }: { type: unknown }) => compiler.wrapCode(`
  const data = []
  let cursor = offset
  while (true) {
    const { value: first } = ctx.u8(buffer, cursor)
    buffer[cursor] = first & 127
    let elem
    try { elem = ${compiler.callType(type, 'cursor')} } finally { buffer[cursor] = first }
    data.push(elem.value)
    cursor += elem.size
    if ((first & 128) === 0) return { value: data, size: cursor - offset }
  }`)];

/** minecraft-data has the last two bits of what a tab list entry changes the wrong way round. */
export function repairPlayerInfo(packets: Record<string, unknown>): void {
  const [, fields] = packets['packet_player_info'] as [string, Array<{ type: [string, { flags?: string[] }] }>];
  const flags = fields[0]?.type[1].flags;
  const hat = flags?.indexOf('update_hat') ?? -1;
  if (flags?.[hat + 1] === 'update_list_order' && hat >= 0) flags.splice(hat, 2, 'update_list_order', 'update_hat');
}
