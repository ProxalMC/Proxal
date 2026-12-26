import * as crypto from 'crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { ProxyEvent } from '../types/events';
import { VERSION } from '../constants';

export class WebSocketBroadcaster {
  private wss: WebSocketServer | null = null;

  /** `onError` hears about a stream that could not start, or died. */
  constructor(
    private getToken: () => string,
    private onError: (message: string) => void = () => {},
  ) {}

  get running(): boolean {
    return this.wss !== null;
  }

  enable(port: number): void {
    if (this.wss) return;  // no-op if already running

    const expected = Buffer.from(this.getToken());
    const wss = new WebSocketServer({
      port,
      // Chat and the Microsoft sign-in code go over this, so nothing outside
      // this machine gets to connect, and nothing on it without the token.
      host: '127.0.0.1',
      verifyClient: ({ req }: { req: { url?: string } }) => {
        const given = Buffer.from(new URLSearchParams(req.url?.split('?')[1]).get('token') ?? '');
        return given.length === expected.length && crypto.timingSafeEqual(given, expected);
      },
    });
    this.wss = wss;
    // Without these two listeners a taken port or one malformed frame is an
    // uncaught exception, and takes the whole proxy down.
    wss.on('error', (err) => {
      if (this.wss === wss) this.wss = null;
      this.onError(`WebSocket stream stopped: ${err.message}`);
    });
    wss.on('connection', (ws) => {
      ws.on('error', () => ws.terminate());
      ws.send(JSON.stringify({ type: 'connected', version: VERSION }));
    });
  }

  disable(): void {
    if (!this.wss) return;
    // close() only stops new connections; open ones would keep the port busy.
    for (const client of this.wss.clients) client.terminate();
    this.wss.close();
    this.wss = null;
  }

  broadcast(event: ProxyEvent): void {
    if (!this.wss) return;
    const json = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(json);
      }
    }
  }
}
