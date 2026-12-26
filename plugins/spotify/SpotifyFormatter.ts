import type { IconLookup } from '../../src/sdk';
import type { SpotifyConfig, SpotifyTrack } from './types';

/** Vanilla drops a chat packet longer than this; "/pc " has to fit in front. */
const MAX_PARTY_MESSAGE = 252;

interface Part {
  text: string;
  color: string;
}

function fields(track: SpotifyTrack, cfg: SpotifyConfig): Part[] {
  const song: Part = { text: track.song || 'Unknown song', color: cfg.colors.song };
  const artist: Part = { text: track.artist || 'Unknown artist', color: cfg.colors.artist };

  switch (cfg.actionbar.layout) {
    case 'artist-song': return [artist, song];
    case 'song-only':   return [song];
    case 'artist-only': return [artist];
    default:            return [song, artist];
  }
}

/** The configured glyph with its colour and the spaces around it. */
function separator(cfg: SpotifyConfig): string {
  return ` ${cfg.colors.separator}${cfg.actionbar.separator} `;
}

function join(parts: Part[], cfg: SpotifyConfig): string {
  return parts
    .filter(part => part.text.length > 0)
    .map(part => `${part.color}${part.text}`)
    .join(separator(cfg));
}

/** Puts the configured prefix in front, unless it is empty. */
function withPrefix(body: string, prefix: string, cfg: SpotifyConfig): string {
  if (!body || !prefix) return body;
  return `${cfg.colors.prefix}${prefix}${separator(cfg)}${body}`;
}

/** The track as it reads on the action bar, behind a note unless a prefix is set. */
export function formatTrack(track: SpotifyTrack, cfg: SpotifyConfig, icon?: IconLookup): string {
  const parts = fields(track, cfg);
  if (cfg.actionbar.album && track.album) {
    parts.push({ text: track.album, color: cfg.colors.album });
  }
  const body = join(parts, cfg);
  const note = cfg.actionbar.prefix ? null : icon?.('spotify');
  return note && body ? `${cfg.colors.song}${note} ${body}` : withPrefix(body, cfg.actionbar.prefix, cfg);
}

/** The line shown while nothing is playing, or '' when it is turned off. */
export function formatIdle(cfg: SpotifyConfig): string {
  if (!cfg.actionbar.idleText) return '';
  return withPrefix(`${cfg.colors.idle}${cfg.actionbar.idleText}`, cfg.actionbar.prefix, cfg);
}

/** The chat line announcing a track. Layout and separator follow the action bar. */
export function formatAnnouncement(track: SpotifyTrack, cfg: SpotifyConfig): string {
  return withPrefix(join(fields(track, cfg), cfg), cfg.announce.prefix, cfg);
}

/** The chat line announcing that playback stopped, or '' when it is empty. */
export function formatStopped(cfg: SpotifyConfig): string {
  if (!cfg.announce.stoppedText) return '';
  return `${cfg.colors.idle}${cfg.announce.stoppedText}`;
}

/**
 * Strips colour codes and newlines: this text goes upstream as a chat message,
 * where a § would be rejected and a newline would split the packet.
 */
export function sanitize(text: string): string {
  return text.replace(/§./g, '').replace(/\s+/g, ' ').trim();
}

/** The answer to `!song` in party chat, already cut to a length Hypixel takes. */
export function formatPartyReply(track: SpotifyTrack | null): string {
  const body = track
    ? `I am currently listening to "${track.song || 'Unknown song'}" by ${track.artist || 'Unknown artist'}.`
    : 'I am not listening to anything on Spotify right now.';

  const clean = sanitize(body);
  return clean.length > MAX_PARTY_MESSAGE
    ? `${clean.slice(0, MAX_PARTY_MESSAGE - 3)}...`
    : clean;
}
