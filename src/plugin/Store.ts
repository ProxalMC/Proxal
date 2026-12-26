import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { fetchBytes, fetchJson } from '../utils/http';
import { describe, parseManifest, STORE_MARK } from './Manifest';
import type { PluginManager } from './PluginManager';

const REPO = 'ProxalMC/community-plugins';
const API = `https://api.github.com/repos/${REPO}`;
/** GitHub answers 60 questions an hour, and a listing takes two. */
const KEPT_MS = 10 * 60_000;
const MAX_BYTES = 1024 * 1024;
/** Stays in its folder, and nothing in it is hidden. So no plugin can bring a STORE_MARK along either. */
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;

interface File { path: string; mode: string; type: string; sha: string; size?: number }
/** What the page shows of a plugin. Only `id`, `name`, `code` and `problem` where Proxal cannot use it. */
export type StorePlugin = { id: string; name: string; code: string; problem: string | null } & Partial<ReturnType<typeof describe>>;
interface Listing { time: number; commit: string; files: File[]; plugins: StorePlugin[] }

/** The plugins of other players, from the repository where each one was read before it got in. */
export class Store {
  private listing: Listing | null = null;
  private busy = new Set<string>();

  /** `folder` is where the player's own plugins are. */
  constructor(private plugins: Pick<PluginManager, 'list' | 'reload' | 'setEnabled' | 'setState'>, private folder: string) {}

  async list(): Promise<StorePlugin[]> {
    if (!this.listing || Date.now() - this.listing.time > KEPT_MS) this.listing = await this.look();
    return this.listing.plugins;
  }

  /** Also updates. `version` is the one the player saw, along with what it may do. */
  install(id: string, version: unknown): Promise<void> {
    return this.alone(id, async () => {
      // Not from a page that was open for hours: the plugin may have been taken out since, for a reason.
      await this.list();
      const { commit, files, plugins } = this.listing!;
      const plugin = plugins.find(other => other.id === id);
      if (!plugin) throw new Error(`There is no ${id} in the store`);
      if (plugin.problem) throw new Error(`${id} cannot be installed: ${plugin.problem}`);
      if (plugin.version !== version) throw new Error(`${plugin.name} has changed in the meantime. Open the store again to see it`);
      const dir = path.join(this.folder, id);
      const mine = this.plugins.list().find(other => other['id'] === id);
      if (mine ? !mine['fromStore'] : fs.existsSync(dir)) throw new Error(`There already is a plugin ${id} that is not from the store`);

      const wanted = files.filter(file => file.path.startsWith(`${id}/`) && file.type !== 'tree');
      const wrong = wanted.find(file => !FILE.test(file.path) || !/^100/.test(file.mode));
      if (wrong) throw new Error(`${wrong.path} does not belong in a plugin`);
      if (wanted.reduce((sum, file) => sum + (file.size ?? Infinity), 0) > MAX_BYTES) throw new Error(`${plugin.name} is larger than 1 MB`);

      // Folders with a dot are not taken for plugins, so nothing half finished is ever loaded.
      const fresh = path.join(this.folder, `.new-${id}`);
      const old = path.join(this.folder, `.old-${id}`);
      const clear = (): void => { for (const left of [fresh, old]) fs.rmSync(left, { recursive: true, force: true }); };
      const contents = await Promise.all(wanted.map(file => download(commit, file)));
      clear();
      try {
        wanted.forEach((file, i) => {
          const target = path.join(fresh, path.relative(id, file.path));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, contents[i]!);
        });
        fs.writeFileSync(path.join(fresh, STORE_MARK), commit);
        if (fs.existsSync(dir)) fs.renameSync(dir, old);
        try {
          fs.renameSync(fresh, dir);
        } catch (err) {
          if (fs.existsSync(old)) fs.renameSync(old, dir);
          throw err;
        }
      } finally {
        clear();
      }
      // One whose folder was deleted by hand may still be noted down as on.
      if (!mine) this.plugins.setState(id, { enabled: false, stoppedBecause: undefined });
      // It is installed either way. What it still needs is in the list of plugins.
      await this.plugins.reload(id).catch(() => {});
    });
  }

  /** Its settings and data stay, for when it is installed again. */
  remove(id: string): Promise<void> {
    return this.alone(id, async () => {
      if (!this.plugins.list().some(plugin => plugin['id'] === id && plugin['fromStore'])) throw new Error(`${id} is not from the store`);
      this.plugins.setEnabled(id, false);
      fs.rmSync(path.join(this.folder, id), { recursive: true, force: true });
      await this.plugins.reload(id);
    });
  }

  /** Two at once would write into the same folder. */
  private async alone(id: string, work: () => Promise<void>): Promise<void> {
    if (this.busy.has(id)) throw new Error(`${id} is being worked on already`);
    this.busy.add(id);
    try {
      await work();
    } finally {
      this.busy.delete(id);
    }
  }

  /** Everything is read from one commit, so what is installed is what was shown. */
  private async look(): Promise<Listing> {
    const { sha: commit } = await ask<{ sha: string }>('/commits/main');
    const { tree: files, truncated } = await ask<{ tree: File[]; truncated: boolean }>(`/git/trees/${commit}?recursive=1`);
    if (truncated) throw new Error('GitHub did not send the whole store');
    const manifests = files.filter(file => /^[^./][^/]*\/manifest\.json$/.test(file.path) && file.type === 'blob');
    // shortcut: one request for each plugin, have the repository build an index once there are hundreds.
    const plugins = await Promise.all(manifests.map(async (file): Promise<StorePlugin> => {
      const id = file.path.split('/')[0]!;
      const code = `https://github.com/${REPO}/tree/${commit}/${id}`;
      const text = (await download(commit, file)).toString();
      try {
        const manifest = parseManifest(JSON.parse(text), id);
        return { id, name: manifest.name, code, problem: null, ...describe(manifest) };
      } catch (err) {
        return { id, name: id, code, problem: (err as Error).message };
      }
    }));
    return { time: Date.now(), commit, files, plugins: plugins.sort((a, b) => a.name.localeCompare(b.name, 'en')) };
  }
}

async function ask<T>(what: string): Promise<T> {
  const { status, body } = await fetchJson(API + what).catch(unreachable);
  if (status === 403 || status === 429) throw new Error('GitHub wants a break from this address. Try again in an hour');
  if (status !== 200 || !body) throw new Error(`GitHub answered with ${status}`);
  return body as T;
}

async function download(commit: string, { path: name, sha }: File): Promise<Buffer> {
  const bytes = await fetchBytes(`https://raw.githubusercontent.com/${REPO}/${commit}/${name}`).catch(unreachable);
  // The way git names a file by what is in it.
  if (crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== sha) throw new Error(`${name} did not arrive the way it is in the store`);
  return bytes;
}

function unreachable(err: Error): never {
  throw new Error(`GitHub could not be reached: ${err.message}`, { cause: err });
}
