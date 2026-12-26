/** The track Lanyard reports a Discord account is listening to. */
export interface SpotifyTrack {
  /** Spotify's track id, or a song/artist fallback when Lanyard omits it. */
  id: string;
  song: string;
  artist: string;
  album: string;
}

export type SpotifyLayout = 'song-artist' | 'artist-song' | 'song-only' | 'artist-only';

export type SpotifyErrorKind = 'network' | 'rate-limited' | 'not-found' | 'unavailable';

export interface SpotifyColors {
  prefix: string;
  song: string;
  artist: string;
  album: string;
  separator: string;
  idle: string;
}

export interface SpotifyConfig {
  /**
   * The Discord account Lanyard is asked about. Lanyard only knows accounts
   * that joined its own Discord, so a wrong or absent id reads as a 404.
   */
  userId: string;
  /** How often the presence is fetched. */
  refreshMs: number;
  actionbar: {
    enabled: boolean;
    layout: SpotifyLayout;
    /** The bare glyph between fields; it is padded with spaces when rendered. */
    separator: string;
    /** Text in front of the track, or '' for none. */
    prefix: string;
    album: boolean;
    /** Keep a line on the bar while nothing is playing. */
    whenIdle: boolean;
    idleText: string;
  };
  announce: {
    enabled: boolean;
    /** Only announce a track the first time it starts, not on every poll. */
    onlyOnChange: boolean;
    onStopped: boolean;
    prefix: string;
    stoppedText: string;
  };
  /** Answers `!song` in party chat with whatever is playing. */
  partySong: boolean;
  colors: SpotifyColors;
}
