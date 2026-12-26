import * as crypto from 'crypto';

type Files = Record<string, string | object>;
interface Entry { path: string; mode: string; type: string; sha: string; size: number }

/** The repository of the plugin store, as far as Proxal asks GitHub for it. */
export class FakeGitHub {
  /** By path, such as `demo/index.js`. */
  files: Record<string, string> = {};
  requests: string[] = [];
  /** Changes what is said to be in it, or what arrives. */
  tree = (entries: Entry[]): Entry[] => entries;
  answer: (url: string) => Response | null = () => null;

  /** Puts a plugin in, or a newer version of it. */
  plugin(id: string, manifest: object, code: string, files: Files = {}): void {
    const all: Files = {
      'manifest.json': { id, name: id, description: 'd', version: '1.0.0', author: 'a', apiVersion: 1, dependencies: [], minecraftVersions: ['*'], permissions: [], ...manifest },
      'index.js': `module.exports.default = class { ${code} };`, 'README.md': 'r', LICENSE: 'l', ...files,
    };
    for (const name of Object.keys(this.files)) if (name.startsWith(`${id}/`)) delete this.files[name];
    for (const [name, content] of Object.entries(all)) this.files[`${id}/${name}`] = typeof content === 'string' ? content : JSON.stringify(content);
  }

  readonly fetch = async (given: unknown): Promise<Response> => {
    const url = String(given);
    this.requests.push(url);
    const special = this.answer(url);
    if (special) return special;
    if (url.endsWith('/commits/main')) return Response.json({ sha: 'c0' });
    if (url.includes('/git/trees/c0')) return Response.json({ truncated: false, tree: this.tree([
      { path: '.github', mode: '040000', type: 'tree', sha: 'x', size: 0 },
      { path: '.github/manifest.json', mode: '100644', type: 'blob', sha: 'x', size: 1 },
      ...Object.entries(this.files).map(([path, text]) => ({
        path, mode: '100644', type: 'blob', size: Buffer.byteLength(text),
        sha: crypto.createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex'),
      })),
    ]) });
    const file = this.files[url.split('/community-plugins/c0/')[1] ?? ''];
    return file === undefined ? new Response('', { status: 404 }) : new Response(file);
  };
}
