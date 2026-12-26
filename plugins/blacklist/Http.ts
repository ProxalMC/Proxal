import { BlacklistErrorKind, TagSource } from './types';
import { JsonResult, fetchJson } from '../../src/sdk';

export interface JsonRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export type JsonResponse = JsonResult;

/**
 * Both blacklist APIs need a body on some calls, which the Hypixel client's
 * GET-only interface cannot express — hence a second, slightly richer client.
 */
export interface JsonHttpClient {
  request(req: JsonRequest): Promise<JsonResponse>;
}

export class BlacklistError extends Error {
  readonly kind: BlacklistErrorKind;
  readonly service: TagSource;

  constructor(service: TagSource, kind: BlacklistErrorKind, message: string) {
    super(message);
    this.name = 'BlacklistError';
    this.kind = kind;
    this.service = service;
  }
}

/** Node 18+ ships a global fetch; this only exists so tests can inject a fake. */
export class FetchJsonClient implements JsonHttpClient {
  async request(req: JsonRequest): Promise<JsonResponse> {
    const headers = { ...(req.headers ?? {}) };
    let payload: string | undefined;
    if (req.body !== undefined) {
      payload = JSON.stringify(req.body);
      headers['Content-Type'] = 'application/json';
    }

    try {
      return await fetchJson(req.url, { method: req.method, headers, body: payload });
    } catch (err) {
      // fetch only says "fetch failed" and keeps the reason in the cause.
      const { message, cause } = err as Error;
      throw new BlacklistError(req.url.includes('seraph') ? 'seraph' : 'urchin', 'network', (cause as Error | undefined)?.message || message);
    }
  }
}

/** Maps the status codes both services share onto our error kinds. */
export function httpFailure(service: TagSource, status: number, detail?: unknown): BlacklistError {
  const message = typeof detail === 'string' && detail.length > 0 ? detail : `request failed (${status})`;
  if (status === 401 || status === 403) return new BlacklistError(service, 'bad-key', message);
  if (status === 429) return new BlacklistError(service, 'rate-limited', message);
  return new BlacklistError(service, 'network', message);
}
