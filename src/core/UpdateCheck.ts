import { ChatComponent } from './MenuUi';
import { fetchJson } from '../utils/http';
import { PacketBus } from './PacketBus';

const REGISTRY = 'https://ghcr.io';
const INTERVAL_MS = 12 * 3_600_000;
const COMMAND = 'docker compose pull && docker compose up -d';
const RELEASE = /^\d+\.\d+\.\d+$/;

export interface UpdateCheckDeps {
  /** `owner/name` on ghcr.io, in lower case. */
  image: string;
  /** Only needed while the image is private. */
  token: string | undefined;
  current: string;
  fetch: typeof fetchJson;
  sendComponents(components: ChatComponent[]): void;
  log: { info(message: string): void; warn(message: string): void };
}

function isNewer(a: string, b: string): boolean {
  return a.localeCompare(b, 'en', { numeric: true }) > 0;
}

/** Looks for newer releases of the image Proxal runs from, and tells the player once per login. */
export class UpdateCheck {
  /** The latest release, if it is newer than this one. */
  newer: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private placed = false;
  private told = false;

  constructor(private deps: UpdateCheckDeps) {}

  start(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Never throws: a failed check must not get in the way of playing. */
  async check(): Promise<void> {
    try {
      const latest = (await this.releases()).reduce((a, b) => (isNewer(b, a) ? b : a), this.deps.current);
      const found = latest === this.deps.current ? null : latest;
      if (found && found !== this.newer) this.deps.log.info(`Proxal ${found} is out, this is ${this.deps.current}. Update with: ${COMMAND}`);
      this.newer = found;
    } catch (err) {
      this.deps.log.warn(`Update check failed: ${(err as Error).message}`);
    }
  }

  /** The registry hands a token to everyone for a public image, and to those who may read a private one. */
  private async releases(): Promise<string[]> {
    const { image, token } = this.deps;
    const login: Record<string, string> = token
      ? { Authorization: `Basic ${Buffer.from(`${image.split('/')[0]}:${token}`).toString('base64')}` }
      : {};
    const access = await this.get(`${REGISTRY}/token?service=ghcr.io&scope=repository:${image}:pull`, login) as { token?: string } | null;
    // shortcut: reads one page of 1000 tags, follow the Link header if Proxal ever has more.
    const list = await this.get(`${REGISTRY}/v2/${image}/tags/list?n=1000`, { Authorization: `Bearer ${access?.token}` }) as { tags?: unknown } | null;
    return Array.isArray(list?.tags) ? list.tags.filter(tag => RELEASE.test(tag)) : [];
  }

  private async get(url: string, headers: Record<string, string>): Promise<unknown> {
    const { status, body } = await this.deps.fetch(url, { headers });
    if (status === 401 || status === 403) {
      throw new Error(`ghcr.io refused access to ${this.deps.image}. While it is private, PROXAL_GITHUB_TOKEN has to hold a token with read:packages.`);
    }
    if (status !== 200) throw new Error(`ghcr.io answered with ${status}`);
    return body;
  }

  /** A client logged in. */
  connected(): void {
    this.placed = false;
    this.told = false;
  }

  subscribe(bus: PacketBus): void {
    // The server places the player and the client confirms it: not before that
    // are they in the world, and past a Microsoft sign-in.
    bus.on('s2c', 'position', () => { this.placed = true; }, 0, { readOnly: true });
    bus.on('c2s', 'position_look', () => {
      if (!this.placed || this.told || !this.newer) return;
      this.told = true;
      this.deps.sendComponents([
        { text: `§eProxal ${this.newer} is out §7(you have ${this.deps.current}). Update with:\n` },
        {
          text: `§f${COMMAND}`,
          clickEvent: { action: 'suggest_command', value: COMMAND },
          hoverEvent: { action: 'show_text', value: '§7Click to put it into the chat box, to copy it from there' },
        },
      ]);
    }, 0, { readOnly: true });
  }
}
