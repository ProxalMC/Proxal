import { EventEmitter } from 'events';
import { createDeserializer, createSerializer, states } from 'minecraft-protocol';

type Coder = {
  createPacketBuffer(packet: { name: string; params: object }): Buffer;
  parsePacketBuffer(bytes: Buffer): { data: { name: string; params: Record<string, unknown> } };
};
const coder = (make: unknown, isServer: boolean): Coder =>
  (make as (options: object) => Coder)({ state: states.PLAY, isServer, version: '1.8.9' });

/** One end of a connection without a socket. Keeps what was written to it, read back from the bytes. */
export class FakeClient extends EventEmitter {
  written: Array<{ name: string; data: Record<string, unknown> }> = [];
  ended = false;
  readonly serializer: Coder;
  readonly deserializer: Coder;
  private readonly reader: Coder;

  /** `isServer` is true for the end that faces the player, as in minecraft-protocol. */
  constructor(isServer: boolean) {
    super();
    this.serializer = coder(createSerializer, isServer);
    this.deserializer = coder(createDeserializer, isServer);
    this.reader = coder(createDeserializer, !isServer);
  }

  writeRaw(bytes: Buffer): void {
    const { name, params } = this.reader.parsePacketBuffer(bytes).data;
    this.written.push({ name, data: params });
  }

  end(): void {
    this.ended = true;
  }
}
