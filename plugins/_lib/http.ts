import { fetchJson, JsonResult } from '../../src/sdk';

/** Handed in, so that tests can answer in place of the web. */
export interface HttpClient {
  get(url: string, headers?: Record<string, string>): Promise<JsonResult>;
}

export const http: HttpClient = { get: (url, headers = {}) => fetchJson(url, { headers }) };
