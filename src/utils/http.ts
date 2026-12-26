/** Long enough for a slow API, short enough that a /who is still worth answering. */
const TIMEOUT_MS = 8000;

export interface JsonResult {
  status: number;
  /** Null when the server sent something other than JSON. */
  body: unknown;
  /** How long a rate-limited caller was told to stay away. */
  retryAfterMs?: number;
  /** Requests left until then, from an API that says so. */
  remaining?: number;
}

/** The one place Proxal talks HTTP. Throws when there is no complete answer in time. */
export async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<JsonResult> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  // Read as text first: a body cut off by the timeout has to throw, not pass for
  // an empty answer, which would read as "no such player" or "no tags".
  const text = await res.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }

  // Hypixel names the seconds left in its window; the others use the standard header.
  const seconds = Number(res.headers.get('retry-after') ?? res.headers.get('ratelimit-reset') ?? NaN);
  const remaining = res.headers.get('ratelimit-remaining');
  return {
    status: res.status,
    body,
    retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
    remaining: remaining !== null && Number.isFinite(Number(remaining)) ? Number(remaining) : undefined,
  };
}

/** A file as it is. Throws unless all of it arrived in time. */
export async function fetchBytes(url: string, timeoutMs = TIMEOUT_MS): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered with ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
