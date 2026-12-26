import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import { fetchJson } from '../src/utils/http';

let server: http.Server;
async function serve(handler: http.RequestListener): Promise<string> {
  server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
afterEach(() => { server.closeAllConnections(); server.close(); });

describe('fetchJson', () => {
  it('gives up on a server that never answers', async () => {
    const url = await serve(() => {});
    await expect(fetchJson(url, {}, 50)).rejects.toThrow(/timeout/i);
  });

  it('gives up on an answer that stalls halfway instead of calling it empty', async () => {
    const url = await serve((_req, res) => { res.writeHead(200); res.write('{"id":'); });
    await expect(fetchJson(url, {}, 50)).rejects.toThrow(/timeout/i);
  });

  it('returns the status with a null body for something that is not JSON', async () => {
    const url = await serve((_req, res) => { res.writeHead(502); res.end('<html>'); });
    expect(await fetchJson(url)).toEqual({ status: 502, body: null, retryAfterMs: undefined });
  });

  it.each(['retry-after', 'ratelimit-reset'])('reads how long to wait from %s', async (header) => {
    const url = await serve((_req, res) => { res.writeHead(429, { [header]: '12' }); res.end('{}'); });
    expect((await fetchJson(url)).retryAfterMs).toBe(12_000);
  });

  it('reads how many requests are left', async () => {
    const url = await serve((_req, res) => { res.writeHead(200, { 'ratelimit-remaining': '0', 'ratelimit-reset': '12' }); res.end('{}'); });
    expect(await fetchJson(url)).toMatchObject({ remaining: 0, retryAfterMs: 12_000 });
  });
});
