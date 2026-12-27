import { MC_VERSION } from '../constants';
import type { PacketDirection } from '../types/events';
import { toJson, toNbt } from './ChatNbt';
import { KEY_EXCHANGE_SINCE } from './KeyExchange';
import { repairPlayerInfo } from './LaterVersions';

type Data = Record<string, unknown>;
interface VersionData {
  version: { version: number; minecraftVersion: string };
  supportFeature(name: string): boolean;
  protocol: { play: Record<'toClient' | 'toServer', { types: Record<string, unknown> }> };
}
const minecraftData = require('minecraft-data') as (version: number | string) => VersionData | null;

/** 1.8 and 26.4.1, as numbers of the protocol. */
const OLDEST = 47;
const NEWEST = 779;
export const SUPPORTED = '1.8 - 26.4.1';

const NO_SENDER = '00000000-0000-0000-0000-000000000000';
const ACTION_BAR = 2;

export interface ChatLine {
  /** From the server a component as JSON, from the client what was typed. */
  message: string;
  /** 2 is the action bar. Only from the server. */
  position?: number;
  /** From another player, and signed or counted: a client that misses one can no longer follow the rest. */
  fixed?: boolean;
}

function dataOf(protocol: number): VersionData | null {
  const data = minecraftData(protocol);
  // For a number it does not know it answers with the nearest release, and it knows snapshots.
  if (data?.version.version !== protocol || !/^\d+\.[\d.]+$/.test(data.version.minecraftVersion)) return null;
  repairPlayerInfo(data.protocol.play.toClient.types);
  return data;
}

/**
 * How one version says what Proxal reads and sends itself. Everywhere else in Proxal
 * that has the names and fields of 1.8, above all `chat`, which was split up later.
 */
export class Dialect {
  /** As the player would name it. Versions that share a protocol cannot be told apart. */
  readonly version: string;
  /** The game state, and tricks that only work there. */
  readonly is18: boolean;
  /** From 1.19 on chat is signed, by whoever is logged in to the server. That is Proxal. */
  readonly signsChat: boolean;
  /**
   * From 1.20.2 on the server describes its world before letting the player in, in
   * a phase with packets of its own that the client can be sent back to.
   */
  readonly configures: boolean;
  /** From 26.4 on the login is another one. */
  readonly exchangesKeys: boolean;
  private readonly nbtText: boolean;
  /** From 1.21.5 on. */
  private readonly newEvents: boolean;
  private readonly play: VersionData['protocol']['play'];

  constructor(protocol: number = OLDEST) {
    const data = dataOf(protocol)!;
    this.is18 = protocol === OLDEST;
    this.version = this.is18 ? MC_VERSION : data.version.minecraftVersion;
    this.play = data.protocol.play;
    this.signsChat = !this.has('toServer', 'chat');
    this.configures = this.has('toClient', 'start_configuration');
    this.nbtText = data.supportFeature('chatPacketsUseNbtComponents');
    this.newEvents = protocol >= 770;
    this.exchangesKeys = protocol >= KEY_EXCHANGE_SINCE;
  }

  static supports(protocol: number): boolean {
    return protocol >= OLDEST && protocol <= NEWEST && dataOf(protocol) !== null;
  }

  has(to: 'toClient' | 'toServer', name: string): boolean {
    return `packet_${name}` in this.play[to].types;
  }

  /** A component from JSON to what the packets hold. */
  text(json: string): unknown {
    return this.nbtText ? toNbt(json, this.newEvents) : json;
  }

  private json(text: unknown): string {
    return this.nbtText ? toJson(text) : String(text);
  }

  /** What a packet says in chat or on the action bar, if it is not called `chat` anyway. */
  readChat(direction: PacketDirection, name: string, data: Data): ChatLine | null {
    if (direction === 'c2s') {
      if (name === 'chat_message') return { message: String(data['message']) };
      return name === 'chat_command' || name === 'chat_command_signed' ? { message: `/${String(data['command'])}` } : null;
    }
    switch (name) {
      case 'system_chat':
        return { message: this.json(data['content']), position: data['isActionBar'] || data['type'] === ACTION_BAR ? ACTION_BAR : 1 };
      case 'action_bar':
        return { message: this.json(data['text']), position: ACTION_BAR };
      case 'title':
        // From 1.11 to 1.16. In 1.8 it is the times, which have no text.
        return data['action'] === 2 && typeof data['text'] === 'string' ? { message: data['text'], position: ACTION_BAR } : null;
      case 'profileless_chat':
        return { message: said(this.json(data['name']), this.json(data['message'])), position: 0 };
      case 'player_chat': {
        const text = data['unsignedChatContent'] ?? data['formattedMessage'] ?? data['signedChatContent'];
        const signed = [data['signature'], data['previousMessages']].some(part => (part as unknown[] | undefined)?.length);
        return { message: said(this.json(data['networkName'] ?? data['senderName']), text ? this.json(text) : JSON.stringify(data['plainMessage'])), position: 0, fixed: signed || data['globalIndex'] !== undefined };
      }
      default:
        return null;
    }
  }

  /** Name and fields of a packet to the client, given those of 1.8. */
  forClient(name: string, data: Data): [name: string, data: Data] {
    if (name === 'chat') {
      if (this.has('toClient', 'chat')) return [name, { sender: NO_SENDER, ...data }];
      const isActionBar = data['position'] === ACTION_BAR;
      return ['system_chat', { content: this.text(String(data['message'])), isActionBar, type: isActionBar ? ACTION_BAR : 1 }];
    }
    if (name === 'title' && !this.has('toClient', 'title')) {
      return [data['action'] === 0 ? 'set_title_text' : 'set_title_subtitle', { text: this.text(String(data['text'])) }];
    }
    if (name === 'player_info' && data['action'] === 'remove_player' && this.has('toClient', 'player_remove')) {
      return ['player_remove', { players: (data['data'] as Array<{ uuid: string }>).map(({ uuid }) => uuid) }];
    }
    if (name === 'resource_pack_send') {
      const offer = { forced: false, ...data };
      // The answer names the pack by this id.
      return this.has('toClient', name) ? [name, offer] : ['add_resource_pack', { uuid: String(data['hash']).slice(0, 32), ...offer }];
    }
    return [name, data];
  }

  /**
   * What makes a client that is in a world already start over in the one of a new
   * login. It takes the login itself for the same world going on. Not for versions
   * with a configuration phase, which clears the world on its own.
   */
  respawnsAfter(login: Data): Data[] {
    const respawn = {
      difficulty: 1, ...login,
      // Hardcore is a bit of it in the older ones.
      gamemode: (login['gameMode'] as number) & 7,
      // None is -1 in the one packet and 255 in the other.
      previousGamemode: (login['previousGameMode'] as number) & 255,
      dimension: login['worldType'] ?? login['dimension'],
      copyMetadata: false,
      portalCooldown: 0,
    };
    // Before 1.16 a respawn into the same dimension changes nothing.
    return typeof respawn.dimension === 'number' ? [{ ...respawn, dimension: respawn.dimension === 0 ? -1 : 0 }, respawn] : [respawn];
  }
}

/** shortcut: the form of ordinary chat, read the server's chat types when whispers have to look like whispers. */
function said(name: string, message: string): string {
  return `{"text":"","extra":["<",${name},"> ",${message}]}`;
}
