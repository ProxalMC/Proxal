import type { HttpClient } from '../_lib/http';
import type { SpotifyErrorKind, SpotifyTrack } from './types';

/**
 * Lanyard mirrors a Discord account's presence over plain HTTP, which is the
 * only way to read Spotify activity without asking the player for OAuth.
 */
const LANYARD_USER = 'https://api.lanyard.rest/v1/users/';

export class LanyardError extends Error {
  readonly kind: SpotifyErrorKind;

  constructor(kind: SpotifyErrorKind, message: string) {
    super(message);
    this.name = 'LanyardError';
    this.kind = kind;
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The track in a Lanyard payload, or null when the account is not listening. */
export function parsePresence(body: unknown): SpotifyTrack | null {
  const root = body as Record<string, unknown> | null;
  if (!root || root['success'] !== true) return null;

  const data = root['data'] as Record<string, unknown> | undefined;
  if (!data || data['listening_to_spotify'] !== true) return null;

  const spotify = data['spotify'] as Record<string, unknown> | undefined;
  if (!spotify) return null;

  const song = text(spotify['song']);
  const artist = text(spotify['artist']);
  if (!song && !artist) return null;

  return {
    // Without a track id, song+artist is still enough to tell one track from
    // the next — which is all the id is ever used for.
    id: text(spotify['track_id']) || `${song}-${artist}`,
    song,
    artist,
    album: text(spotify['album']),
  };
}

export class LanyardApi {
  private http: HttpClient;

  constructor(http: HttpClient) {
    this.http = http;
  }

  /** Null means the account is online but not playing anything right now. */
  async fetchTrack(userId: string): Promise<SpotifyTrack | null> {
    let res;
    try {
      res = await this.http.get(LANYARD_USER + encodeURIComponent(userId));
    } catch (err) {
      throw new LanyardError('network', (err as Error).message);
    }

    if (res.status === 404) {
      throw new LanyardError('not-found', `Lanyard does not know the user ${userId}`);
    }
    if (res.status === 429) throw new LanyardError('rate-limited', 'Lanyard rate limit hit');
    if (res.status !== 200) throw new LanyardError('unavailable', `Lanyard returned ${res.status}`);

    return parsePresence(res.body);
  }
}
