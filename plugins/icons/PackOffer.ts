import * as crypto from 'crypto';
import * as fs from 'fs';
import type * as http from 'http';
import type { Packets } from '../_lib/packets';

/** What the 1.8 client answers to an offered pack. */
const LOADED = 0;
const DECLINED = 1;
const FAILED = 2;
const ANSWERS = ['loaded', 'declined', 'failed to load', 'accepted, downloading'];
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
    this.deps.log.info(`Icon pack offered: ${url}`);
    this.deps.sendToClient('resource_pack_send', { url, hash: pack.hash });
  }

  subscribe(packets: Packets): void {
    // The client's answer to being placed in the world. Any earlier, and the end
    // of the loading screen would close the question again.
    packets.on('c2s', 'position_look', () => {
      if (this.spawned || !this.placed) return;
      this.spawned = true;
      this.refresh();
    });

    // A new world opens a loading screen over the question, which counts as no
    // answer at all. So an open question is asked again once the player stands there.
    for (const name of ['login', 'respawn']) {
      packets.on('s2c', name, () => {
        if (this.answered) return;
        this.spawned = false;
        this.placed = false;
      });
    }
    packets.on('s2c', 'position', () => { this.placed = true; });

    packets.on('c2s', 'resource_pack_receive', (event) => {
      const { hash, result } = event.data as { hash: string; result: number };
      if (hash !== this.deps.pack?.hash) {
        // The client holds one server pack at a time, so theirs replaced ours.
        if (result === LOADED) this.setLoaded(false);
        return;
      }
      event.cancel(); // The server never offered this one.
      this.answered = true;
      this.deps.log.info(`Icon pack ${ANSWERS[result] ?? `answered with ${result}`}`);
      if (result === LOADED) this.setLoaded(true);
      if (result === DECLINED) {
        this.deps.sendChat([
          '§7Icon pack declined, badges stay text. Set §fServer Resource Packs §7to §fEnabled §7for this server to get it, or stop the offer with §f/proxal icons off§7.',
        ]);
      }
      if (result === FAILED) this.deps.sendChat(['§cThe icon pack could not be loaded, badges stay text.']);
    });
  }

  private setLoaded(loaded: boolean): void {
    if (this.isLoaded === loaded) return;
    this.isLoaded = loaded;
    this.deps.onChange();
  }
}
