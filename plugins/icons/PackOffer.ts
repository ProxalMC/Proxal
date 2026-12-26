import * as crypto from 'crypto';
import * as fs from 'fs';
import type * as http from 'http';
import type { Packets } from '../_lib/packets';

/** What the client answers to an offered pack. Those after ACCEPTED are of 1.20.3 and later. */
const LOADED = 0;
const DECLINED = 1;
const FAILED = 2;
const ACCEPTED = 3;
const DOWNLOADED = 4;
const INVALID_URL = 5;
const FAILED_RELOAD = 6;
const ANSWERS = ['loaded', 'declined', 'failed to load', 'accepted, downloading', 'downloaded', 'has an address the game does not take', 'failed to load', 'dropped'];
/** For installing by hand. Unlike the offered address it stays the same when the icons change. */
export const DOWNLOAD_PATH = '/proxal-icons.zip';

export interface PackOfferDeps {
  pack: Pack | null;
  /** The player put the pack into the game by hand, so there is nothing to offer or wait for. */
  installed(): boolean;
  /** `host:port` at which the client reaches Proxal, or null when that is unknown. */
  endpoint(): string | null;
  sendToClient(name: string, data: Record<string, unknown>): void;
  sendChat(lines: string[]): void;
  /** Told whenever icons became drawable, or stopped being so. */
  onChange(): void;
  log: { info(message: string): void };
}

export interface Pack {
  hash: string;
  /** Where it is served. Changes with the pack, so that no game keeps an old one. */
  path: string;
  serve: http.RequestListener;
}

/** Reads the zip built by `tools/build-font-page.py`. Null without a readable file: Proxal runs on, in text. */
export function readPack(file: string, log: { error(message: string): void }): Pack | null {
  let zip: Buffer;
  try {
    zip = fs.readFileSync(file);
  } catch (err) {
    log.error(`Icon pack could not be read, icons stay text: ${(err as Error).message}`);
    return null;
  }
  const hash = crypto.createHash('sha1').update(zip).digest('hex');
  return {
    hash,
    path: `/${hash}.zip`,
    serve: (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, Connection: 'close' }).end(zip);
    },
  };
}

interface Answer {
  /** From 1.20.3 on. */
  uuid?: string;
  /** Up to 1.9.4. */
  hash?: string;
  result: number;
}

/**
 * Hands the client Proxal's icon pack the way a server would, so nothing has to
 * be installed, and knows from the answer whether the icons can be drawn.
 */
export class PackOffer {
  private spawned = false;
  /** Since the last world change the server has said where the player stands. */
  private placed = false;
  private answered = false;
  private isLoaded = false;
  /** Packs the client was asked about, oldest first. It has one question open at most: the next replaces it. */
  private asked: Array<{ ours: boolean; accepted: boolean }> = [];
  /** The server has a pack of its own, on a version where the client holds one at a time. */
  private replaced = false;

  constructor(private deps: PackOfferDeps) {}

  /** True while the client has the icons, and not some server's pack in their place. */
  get loaded(): boolean {
    return this.isLoaded || this.deps.installed();
  }

  /** The player is in the world already, so nothing will say so again. */
  inWorld(): void {
    this.spawned = true;
    this.placed = true;
    this.refresh();
  }

  /** Offers the pack to a player who is in the world and does not have it. */
  refresh(): void {
    const { pack } = this.deps;
    const endpoint = this.deps.endpoint();
    if (!pack || !endpoint || !this.spawned || this.loaded) return;
    const url = `http://${endpoint}${pack.path}`;
    this.answered = false;
    this.ask(true);
    this.deps.log.info(`Icon pack offered: ${url}`);
    this.deps.sendToClient('resource_pack_send', { url, hash: pack.hash });
  }

  subscribe(packets: Packets): void {
    // The client's answer to being placed in the world. Any earlier, and the end
    // of the loading screen would close the question again.
    packets.on('c2s', 'position_look', () => {
      if (this.spawned || !this.placed) return;
      this.spawned = true;
      if (!this.replaced) this.refresh();
    });

    // A new world opens a loading screen over the question, which counts as no
    // answer at all. So an open question is asked again once the player stands there.
    for (const name of ['login', 'respawn']) {
      packets.on('s2c', name, () => {
        this.asked = this.asked.filter(({ accepted }) => accepted);
        if (this.answered) return;
        this.spawned = false;
        this.placed = false;
      });
    }
    packets.on('s2c', 'position', () => { this.placed = true; });

    packets.on('s2c', 'resource_pack_send', () => {
      this.replaced = true;
      this.ask(false);
    });
    // From 1.20.3 on, where packs add up. Without an id it means all of them.
    packets.on('s2c', 'remove_resource_pack', ({ data }) => {
      if (data['uuid'] || !this.isLoaded) return;
      this.answered = false; // Offers it again in the next world.
      this.setLoaded(false);
    });

    packets.on('c2s', 'resource_pack_receive', (event) => {
      const { result, uuid } = event.data as unknown as Answer;
      if (!this.isOurs(event.data as unknown as Answer)) {
        // Before 1.20.3 the client holds one server pack at a time, so theirs replaced ours.
        if (result === LOADED && uuid === undefined) this.setLoaded(false);
        return;
      }
      event.cancel(); // The server never offered this one.
      this.answered = true;
      this.deps.log.info(`Icon pack ${ANSWERS[result] ?? `answered with ${result}`}`);
      if (result !== ACCEPTED && result !== DOWNLOADED) this.setLoaded(result === LOADED);
      if (result === DECLINED) {
        this.deps.sendChat([
          '§7Icon pack declined, badges stay text. Set §fServer Resource Packs §7to §fEnabled §7for this server to get it, or stop the offer with §f/proxal icons off§7.',
        ]);
      }
      if ([FAILED, INVALID_URL, FAILED_RELOAD].includes(result)) this.deps.sendChat(['§cThe icon pack could not be loaded, badges stay text.']);
    });
  }

  private ask(ours: boolean): void {
    this.asked = [...this.asked.filter(({ accepted }) => accepted), { ours, accepted: false }];
  }

  private isOurs({ uuid, hash, result }: Answer): boolean {
    const { pack } = this.deps;
    if (uuid !== undefined) return pack?.hash.startsWith(uuid.replaceAll('-', '')) ?? false;
    if (hash !== undefined) return hash === pack?.hash;
    // From 1.10 to 1.20.2 the answer does not say which pack it is about. A new pack
    // stops the download of the one before, so that one fails and the last one loads.
    // shortcut: an answer that crosses the next question counts for that, hold their pack back if it matters.
    const about = result === FAILED ? this.asked[0] : this.asked.at(-1);
    if (about && result === ACCEPTED) about.accepted = true;
    else this.asked = result === LOADED ? [] : this.asked.filter(one => one !== about);
    return about?.ours ?? false;
  }

  private setLoaded(loaded: boolean): void {
    if (this.isLoaded === loaded) return;
    this.isLoaded = loaded;
    this.deps.onChange();
  }
}
