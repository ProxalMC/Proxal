import * as http from 'http';

/** Hands web requests on the Minecraft port to whoever asked for their address. */
export class WebRoutes {
  private routes = new Map<string, { owner: string; answer: http.RequestListener }>();
  /** Not listening itself: ProxyCore feeds it. */
  readonly server = http.createServer((req, res) => {
    (this.routes.get(req.url!.split('?')[0]!)?.answer ?? this.otherwise)(req, res);
  });

  constructor(private otherwise: http.RequestListener) {}

  add(owner: string, path: string, answer: http.RequestListener): void {
    if (!path.startsWith('/') || path === '/') throw new Error(`"${path}" is no address a plugin can have`);
    const taken = this.routes.get(path);
    if (taken && taken.owner !== owner) throw new Error(`${path} already belongs to ${taken.owner}`);
    this.routes.set(path, { owner, answer });
  }

  remove(owner: string): void {
    for (const [path, route] of this.routes) if (route.owner === owner) this.routes.delete(path);
  }
}
