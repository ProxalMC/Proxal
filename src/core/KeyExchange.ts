import * as crypto from 'crypto';
import type { EventEmitter } from 'events';
import type { Duplex, Writable } from 'stream';

const minecraftData = require('minecraft-data') as (version: string) => { version: { version: number } };

/**
 * The login of 26.4. Both ends agree on the keys with X25519 instead of RSA, each
 * direction has one of its own, and encryption and compression only start once the
 * other side has confirmed it. minecraft-protocol only knows the login before that.
 */
export const KEY_EXCHANGE_SINCE = 778;

const ENCRYPTION = 1;
export const COMPRESSION = 2;
const SESSION_SERVER = 'https://sessionserver.mojang.com/session/minecraft';
const SERVER_NAME = 'server';
/** Fixed in the game, behind the salt of the server. */
const SALT = Buffer.from('2c57d311d9daf28773382f892c0a48fc5e4ac355533c9a90', 'hex');

type Data = Record<string, unknown>;
type Peer = EventEmitter & {
  /** Only of a client that has joined Proxal. */
  protocolVersion: number;
  version: string;
  username: string;
  uuid: string;
  profile?: unknown;
  ended: boolean;
  session?: { selectedProfile: { id: string } };
  compressionThreshold: number;
  setCompressionThreshold(threshold: number): void;
  cipher: Writable | null;
  decipher: Writable | null;
  framer: Duplex;
  splitter: Duplex;
  socket: Duplex;
  write(name: string, data: Data): void;
  end(reason: string, asJson?: string): void;
};
interface LoginServer { onlineModeExceptions: Record<string, boolean> }
interface Account { haveCredentials?: boolean; accessToken?: string }

export interface Exchange {
  /** Whose keys these are. The other side only has the public half. */
  side: 'client' | 'server';
  privateKey: crypto.KeyObject;
  /** Both as they are on the wire. */
  clientKey: Buffer;
  serverKey: Buffer;
  serverName: string;
  clientName: string;
  salt: bigint;
  protocol: number;
  authenticate: boolean;
}

export interface SessionKeys {
  /** Proves that both ends saw the same exchange. */
  signature: Buffer;
  /** What Mojang is asked about. */
  serverId: string;
  cipher: crypto.Cipheriv;
  decipher: crypto.Decipheriv;
}

function createKeyPair(): { privateKey: crypto.KeyObject; publicKey: Buffer } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519');
  return { privateKey, publicKey: publicKey.export({ type: 'spki', format: 'der' }) };
}

/** What java.util.Random gives for the hash of the signature: the start of the one stream, then of the other. */
function initialVectors(signature: Buffer): [toClient: Buffer, toServer: Buffer] {
  const mask = (1n << 48n) - 1n;
  const hash = signature.reduce((sum, byte) => (Math.imul(sum, 31) + (byte << 24 >> 24)) | 0, 1);
  let seed = (BigInt(hash) ^ 0x5deece66dn) & mask;
  const bytes = Buffer.alloc(32);
  for (let at = 0; at < bytes.length; at += 4) {
    seed = (seed * 0x5deece66dn + 11n) & mask;
    bytes.writeUInt32LE(Number(seed >> 16n), at);
  }
  return [bytes.subarray(0, 16), bytes.subarray(16)];
}

export function deriveKeys({ side, privateKey, clientKey, serverKey, serverName, clientName, salt, protocol, authenticate }: Exchange): SessionKeys {
  const publicKey = crypto.createPublicKey({ key: side === 'client' ? serverKey : clientKey, type: 'spki', format: 'der' });
  const shared = crypto.diffieHellman({ privateKey, publicKey });
  const nonce = Buffer.alloc(8);
  nonce.writeBigInt64BE(salt);
  const version = Buffer.alloc(4);
  version.writeInt32BE(protocol);
  const names = `a=${serverName};b=${clientName}`;
  const derive = (purpose: string, size: number): Buffer => Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([nonce, SALT]), purpose, size));
  const sign = (purpose: string, parts: Array<string | Buffer>): Buffer => {
    const mac = crypto.createHmac('sha256', derive(`${purpose};${names}`, 32));
    parts.forEach((part, i) => mac.update(i === 0 ? '' : '+').update(part));
    return mac.digest();
  };

  const signature = sign('verify', [version, nonce, Buffer.from([authenticate ? 1 : 2]), serverName, serverKey, clientName, clientKey]);
  // 25 bytes are exactly 40 digits.
  const digest = sign('authenticate', [serverKey, clientKey]).subarray(0, 25);
  const serverId = BigInt(`0x${digest.toString('hex')}`).toString(32).toUpperCase().padStart(40, '0');

  const [ivToClient, ivToServer] = initialVectors(signature);
  const toClient = [derive(`a_to_b;${names};protocol=${protocol}`, 16), ivToClient] as const;
  const toServer = [derive(`b_to_a;${names};protocol=${protocol}`, 16), ivToServer] as const;
  const [out, into] = side === 'client' ? [toServer, toClient] : [toClient, toServer];
  return {
    signature, serverId,
    cipher: crypto.createCipheriv('aes-128-cfb8', ...out),
    decipher: crypto.createDecipheriv('aes-128-cfb8', ...into),
  };
}

/** As setEncryption of minecraft-protocol, which has one key for both directions. */
function encrypt(peer: Peer, { cipher, decipher }: SessionKeys): void {
  for (const stream of [cipher, decipher]) stream.on('error', (err: Error) => peer.emit('error', err));
  peer.cipher = cipher;
  peer.framer.unpipe(peer.socket);
  peer.framer.pipe(cipher).pipe(peer.socket);
  peer.decipher = decipher;
  peer.socket.unpipe(peer.splitter);
  peer.socket.pipe(decipher).pipe(peer.splitter);
}

/** Takes the login to a server over from minecraft-protocol. `account` is filled by it, once it has signed in. */
export function logInWithKeys(client: Peer, account: Account): void {
  let keys: SessionKeys | null = null;
  let threshold: number | null = null;
  const apply = (options: number): void => {
    if (options & ENCRYPTION) {
      if (!keys) throw new Error('The server wants encryption without a key');
      encrypt(client, keys);
    }
    if (options & COMPRESSION) {
      if (threshold === null) throw new Error('The server wants compression without a threshold');
      client.compressionThreshold = threshold;
    }
  };
  const guard = (step: () => void): void => {
    try {
      step();
    } catch (err) {
      client.emit('error', err);
      client.end('Invalid login');
    }
  };

  client.removeAllListeners('compress');
  client.once('compress', (packet: { threshold: number }) => { threshold = packet.threshold; });
  client.on('apply_options', ({ options }: { options: number }) => {
    client.write('options_applied', {});
    guard(() => apply(options));
  });
  // Behind the confirmation, which is the last packet of the login, and ahead of the first one after it.
  client.prependOnceListener('success', ({ options }: { options: number }) => client.prependOnceListener('state', () => guard(() => apply(options))));

  client.removeAllListeners('encryption_begin');
  client.once('encryption_begin', (packet: { publicKey: Buffer; serverId: string; salt: bigint; shouldAuthenticate: boolean }) => {
    void (async () => {
      const { privateKey, publicKey } = createKeyPair();
      const derived = deriveKeys({
        side: 'client', privateKey, clientKey: publicKey, serverKey: packet.publicKey, serverName: packet.serverId, clientName: client.username,
        salt: BigInt(packet.salt), protocol: minecraftData(client.version).version.version, authenticate: packet.shouldAuthenticate,
      });
      if (packet.shouldAuthenticate) {
        if (!account.haveCredentials) throw new Error('The server only lets in players who are signed in to Microsoft');
        const response = await fetch(`${SESSION_SERVER}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accessToken: account.accessToken, selectedProfile: client.session!.selectedProfile.id, serverId: derived.serverId }),
        });
        if (!response.ok) throw new Error(`Mojang refused the login (HTTP ${response.status})`);
      }
      keys = derived;
      client.write('encryption_begin', { publicKey, signature: derived.signature });
    })().catch((err: Error) => {
      client.emit('error', err);
      client.end('Invalid login');
    });
  });
}

/** Asks the client for proof of who it is, and Mojang whether that is true. */
async function authenticate(client: Peer, username: string): Promise<{ id: string; name: string }> {
  const { privateKey, publicKey } = createKeyPair();
  const salt = crypto.randomBytes(8).readBigInt64BE();
  const answer = new Promise<{ publicKey: Buffer; signature: Buffer }>(resolve => client.once('encryption_begin', resolve));
  client.write('encryption_begin', { salt, serverId: SERVER_NAME, publicKey, shouldAuthenticate: true });
  const { publicKey: clientKey, signature } = await answer;
  const keys = deriveKeys({
    side: 'server', privateKey, clientKey, serverKey: publicKey, serverName: SERVER_NAME, clientName: username,
    salt, protocol: client.protocolVersion, authenticate: true,
  });
  if (!crypto.timingSafeEqual(signature, keys.signature)) throw new Error('the keys do not match');

  const response = await fetch(`${SESSION_SERVER}/hasJoined?${new URLSearchParams({ username, serverId: keys.serverId })}`);
  // Mojang answers with nothing at all when it does not know of that login.
  if (response.status !== 200) throw new Error(`Mojang does not know of it (HTTP ${response.status})`);
  const profile = await response.json() as { id: string; name: string };

  const applied = new Promise(resolve => client.once('options_applied', resolve));
  client.write('apply_options', { options: ENCRYPTION });
  await applied;
  encrypt(client, keys);
  return profile;
}

/** Takes the login of a client over from minecraft-protocol, up to where the player is known. */
export function acceptWithKeys(client: Peer, server: LoginServer, online: () => boolean, refuse: (reason: Error) => void): void {
  // Its own call right behind the packet would start to compress too early.
  const { setCompressionThreshold } = client;
  client.setCompressionThreshold = threshold => client.prependOnceListener('state', () => setCompressionThreshold.call(client, threshold));

  const [logIn] = client.listeners('login_start') as Array<(packet: Data) => void>;
  client.removeAllListeners('login_start');
  client.once('login_start', (packet: { username: string }) => {
    void (async () => {
      if (!online()) {
        logIn!(packet);
        return;
      }
      const profile = await authenticate(client, packet.username);
      if (client.ended) return;
      const { write } = client;
      client.write = (name, data) => {
        // Right before this it has given the client the id of an offline player.
        if (name === 'compress') {
          client.uuid = profile.id.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
          client.profile = profile;
        }
        write.call(client, name, data);
      };
      // The rest is up to minecraft-protocol, which has no other way to be told that the check is done.
      // It is through with that before anybody else can log in under this name.
      const name = profile.name.toLowerCase();
      server.onlineModeExceptions[name] = true;
      try {
        logIn!({ ...packet, username: profile.name });
      } finally {
        delete server.onlineModeExceptions[name];
      }
    })().catch(refuse);
  });
}
