/**
 * ChanceTEK One — AI Voice Copilot Validated Tool Execution Engine
 *
 * Routes each validated tool call to its specialized agent domain:
 * - Music Discovery Agent (catalogIndex.ts)
 * - Playlist Intelligence Agent (playlistEngine.ts + playlistStore.ts)
 * - Playback Control Agent (validated CopilotPlaybackDirective emitters)
 * - Personalization Agent (user-scoped favorites, history, preferences)
 *
 * Enforces:
 * - Tool allow-list & strict argument validation
 * - Account-level ownership & RBAC checks
 * - Idempotency keys for mutating actions
 * - Explicit human confirmation for destructive operations (delete_playlist)
 * - Zero fabricated tracks, artists, albums, or fake successes
 */

import crypto from 'crypto';
import { Track } from '@/types/media';
import { Playlist, PlaylistItem } from '@/types/playlist';
import {
  deleteServerPlaylist,
  getServerPlaylistById,
  listVisibleServerPlaylists,
  upsertServerPlaylist,
} from '@/lib/server/playlistStore';
import {
  CopilotAgentRole,
  CopilotCatalogAlbumSummary,
  CopilotCatalogArtistSummary,
  CopilotClientContext,
  CopilotPendingConfirmation,
  CopilotPlaybackDirective,
  CopilotPlaylistResult,
} from '@/types/voiceCopilot';
import {
  ALLOWED_COPILOT_TOOLS,
  CopilotActor,
  getIdempotentResult,
  issueConfirmationToken,
  makeToolIdempotencyKey,
  sanitizeNumberArg,
  sanitizeStringArg,
  sanitizeStringArrayArg,
  setIdempotentResult,
} from '@/lib/voiceCopilot/security';
import {
  findSimilarCatalogSongs,
  loadLiveCatalog,
  recommendCatalogMusic,
  searchCatalogAlbums,
  searchCatalogArtists,
  searchCatalogByDescription,
  searchCatalogByEra,
  searchCatalogByMood,
  searchCatalogSongs,
} from '@/lib/voiceCopilot/catalogIndex';
import { generateIntelligentPlaylist, PlaylistSectionSpec } from '@/lib/voiceCopilot/playlistEngine';

export interface ToolExecutionOutcome {
  ok: boolean;
  verified: boolean;
  agent: CopilotAgentRole;
  summary: string;
  data: Record<string, unknown>;
  tracks?: Track[];
  artists?: CopilotCatalogArtistSummary[];
  albums?: CopilotCatalogAlbumSummary[];
  playlists?: Playlist[];
  playlistResult?: CopilotPlaylistResult;
  directives?: CopilotPlaybackDirective[];
  pendingConfirmation?: CopilotPendingConfirmation;
  memoryUpdates?: {
    shortTermNote?: string;
    learnedGenres?: string[];
    learnedArtists?: string[];
    learnedVibes?: string[];
    explicitFact?: string;
  };
  error?: string;
}

const MUTATING_TOOLS = new Set([
  'create_playlist',
  'generate_playlist',
  'add_song_to_playlist',
  'remove_song_from_playlist',
  'reorder_playlist',
  'rename_playlist',
  'save_playlist',
  'delete_playlist',
]);

export function mapToolToAgent(toolName: string): CopilotAgentRole {
  if (
    toolName.startsWith('search_') ||
    toolName === 'find_similar_songs' ||
    toolName === 'recommend_music'
  ) {
    return 'music_discovery';
  }
  if (
    toolName.includes('playlist') &&
    toolName !== 'play_playlist' &&
    toolName !== 'repeat_playlist' &&
    toolName !== 'shuffle_playlist' &&
    toolName !== 'retrieve_saved_playlists'
  ) {
    return 'playlist_intelligence';
  }
  if (
    toolName.startsWith('play_') ||
    toolName.includes('playback') ||
    toolName.includes('queue') ||
    toolName.includes('track') ||
    toolName.includes('repeat_') ||
    toolName === 'shuffle_playlist' ||
    toolName === 'adjust_volume' ||
    toolName === 'navigate_platform'
  ) {
    return 'playback_control';
  }
  if (toolName.startsWith('retrieve_') || toolName === 'update_listening_preferences') {
    return 'personalization';
  }
  return 'voice_orchestrator';
}

function makeDirectiveId(type: string): string {
  return `dir_${type}_${crypto.randomBytes(4).toString('hex')}`;
}

function norm(s?: string | null): string {
  return (s || '').toLowerCase().trim();
}

async function resolveAccessiblePlaylist(
  params: { playlistId?: string; playlistName?: string },
  actor: CopilotActor,
  context?: CopilotClientContext
): Promise<Playlist | null> {
  const viewer = actor.authenticated
    ? { userId: actor.userId, email: actor.email, isAdmin: actor.isAdmin }
    : undefined;

  const pid = sanitizeStringArg(params.playlistId, 140) || context?.activePlaylistId || '';
  if (pid) {
    const found = await getServerPlaylistById(pid, viewer);
    if (found) return found;
  }

  const name = sanitizeStringArg(params.playlistName, 140);
  if (name) {
    const { playlists } = await listVisibleServerPlaylists(viewer);
    const target = norm(name);
    const exact = playlists.find((p) => norm(p.name) === target);
    if (exact) return exact;
    const partial = playlists.find((p) => norm(p.name).includes(target));
    if (partial) return partial;
  }

  return null;
}

function canActorEditPlaylist(pl: Playlist, actor: CopilotActor): boolean {
  if (!actor.authenticated) return false;
  if (actor.isAdmin) return true;
  if (pl.ownerId === actor.userId) return true;
  if (actor.email && pl.ownerEmail && norm(pl.ownerEmail) === norm(actor.email)) return true;
  return false;
}

export async function executeCopilotTool(params: {
  toolName: string;
  args: Record<string, unknown>;
  actor: CopilotActor;
  context?: CopilotClientContext;
  requestIdempotencyKey?: string;
  confirmedDestructive?: boolean;
}): Promise<ToolExecutionOutcome> {
  const { toolName, args, actor, context, requestIdempotencyKey, confirmedDestructive } = params;
  const agent = mapToolToAgent(toolName);

  if (!ALLOWED_COPILOT_TOOLS.has(toolName)) {
    return {
      ok: false,
      verified: false,
      agent: 'voice_orchestrator',
      summary: `Tool "${toolName}" is not authorized.`,
      data: { error: 'UNAUTHORIZED_TOOL' },
      error: `Unauthorized or unsupported tool: ${toolName}`,
    };
  }

  // Idempotency guard on mutating operations so retries never duplicate playlists or edits
  const idemKey =
    MUTATING_TOOLS.has(toolName) && !confirmedDestructive
      ? makeToolIdempotencyKey(actor.userId, requestIdempotencyKey, toolName, args)
      : null;

  if (idemKey) {
    const cached = getIdempotentResult<ToolExecutionOutcome>(idemKey);
    if (cached) {
      return cached;
    }
  }

  const finalize = (outcome: ToolExecutionOutcome): ToolExecutionOutcome => {
    if (idemKey && outcome.ok && !outcome.pendingConfirmation) {
      setIdempotentResult(idemKey, outcome);
    }
    return outcome;
  };

  try {
    switch (toolName) {
      // ── DISCOVERY TOOLS ────────────────────────────────────────────────────
      case 'search_songs': {
        const res = await searchCatalogSongs({
          query: sanitizeStringArg(args.query, 160) || undefined,
          artist: sanitizeStringArg(args.artist, 120) || undefined,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          minBpm: sanitizeNumberArg(args.minBpm, 40, 220),
          maxBpm: sanitizeNumberArg(args.maxBpm, 40, 220),
          independentOnly: Boolean(args.independentOnly),
          limit: sanitizeNumberArg(args.limit, 1, 30) || 12,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Found ${res.tracks.length} matching track(s) out of ${res.totalMatches} catalog matches.`,
          data: {
            totalMatches: res.totalMatches,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              albumTitle: t.albumTitle,
              genre: t.genre,
              bpm: t.bpm,
              releaseYear: t.releaseYear,
              duration: t.duration,
            })),
          },
          tracks: res.tracks,
        });
      }

      case 'search_artists': {
        const res = await searchCatalogArtists({
          query: sanitizeStringArg(args.query, 120) || undefined,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          independentOnly: Boolean(args.independentOnly),
          limit: sanitizeNumberArg(args.limit, 1, 20) || 10,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Found ${res.artists.length} artist(s)${args.independentOnly ? ' (independent creators)' : ''}.`,
          data: { totalMatches: res.totalMatches, artists: res.artists },
          artists: res.artists,
        });
      }

      case 'search_albums': {
        const res = await searchCatalogAlbums({
          query: sanitizeStringArg(args.query, 120) || undefined,
          artist: sanitizeStringArg(args.artist, 120) || undefined,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          limit: sanitizeNumberArg(args.limit, 1, 15) || 8,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Found ${res.albums.length} album(s) in the catalog.`,
          data: { totalMatches: res.totalMatches, albums: res.albums },
          albums: res.albums,
        });
      }

      case 'search_genres': {
        const catalog = await loadLiveCatalog();
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Retrieved ${catalog.genres.length} live catalog genres.`,
          data: { totalTracks: catalog.tracks.length, genres: catalog.genres.slice(0, 30) },
        });
      }

      case 'search_music_by_mood': {
        const mood = sanitizeStringArg(args.mood, 120) || 'relaxing';
        const res = await searchCatalogByMood({
          mood,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          limit: sanitizeNumberArg(args.limit, 1, 25) || 12,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Matched ${res.tracks.length} tracks for "${mood}" mood.`,
          data: {
            mood,
            totalMatches: res.totalMatches,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              genre: t.genre,
              bpm: t.bpm,
              releaseYear: t.releaseYear,
            })),
          },
          tracks: res.tracks,
        });
      }

      case 'search_music_by_era': {
        const era = sanitizeStringArg(args.era, 80) || '90s';
        const res = await searchCatalogByEra({
          era,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          limit: sanitizeNumberArg(args.limit, 1, 25) || 15,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Found ${res.tracks.length} tracks for era "${res.eraLabel}".`,
          data: {
            era: res.eraLabel,
            totalMatches: res.totalMatches,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              genre: t.genre,
              releaseYear: t.releaseYear,
              bpm: t.bpm,
            })),
          },
          tracks: res.tracks,
        });
      }

      case 'search_music_by_description': {
        const description = sanitizeStringArg(args.description, 260);
        const res = await searchCatalogByDescription({
          description,
          independentOnly: Boolean(args.independentOnly),
          limit: sanitizeNumberArg(args.limit, 1, 25) || 12,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Found ${res.tracks.length} catalog tracks matching "${description}".`,
          data: {
            totalMatches: res.totalMatches,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              genre: t.genre,
              bpm: t.bpm,
              releaseYear: t.releaseYear,
            })),
          },
          tracks: res.tracks,
        });
      }

      case 'find_similar_songs': {
        const res = await findSimilarCatalogSongs({
          seedTrackId: sanitizeStringArg(args.seedTrackId, 120) || context?.currentTrack?.id,
          seedTitle: sanitizeStringArg(args.seedTitle, 140) || context?.currentTrack?.title,
          seedArtist: sanitizeStringArg(args.seedArtist, 120) || context?.currentTrack?.artistName,
          limit: sanitizeNumberArg(args.limit, 1, 20) || 10,
        });
        return finalize({
          ok: res.tracks.length > 0,
          verified: true,
          agent,
          summary: res.seedTrack
            ? `Found ${res.tracks.length} songs similar to "${res.seedTrack.title}" by ${res.seedTrack.artistName}.`
            : 'No reference track was active or found to match against.',
          data: {
            seedTrack: res.seedTrack
              ? { id: res.seedTrack.id, title: res.seedTrack.title, artistName: res.seedTrack.artistName }
              : null,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              genre: t.genre,
              bpm: t.bpm,
            })),
          },
          tracks: res.tracks,
        });
      }

      case 'recommend_music': {
        const res = await recommendCatalogMusic({
          context,
          mood: sanitizeStringArg(args.mood, 80) || undefined,
          genre: sanitizeStringArg(args.genre, 80) || undefined,
          unheardOnly: Boolean(args.unheardOnly),
          independentOnly: Boolean(args.independentOnly),
          limit: sanitizeNumberArg(args.limit, 1, 20) || 12,
        });
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Recommended ${res.tracks.length} tracks based on ${res.basis}.`,
          data: {
            basis: res.basis,
            tracks: res.tracks.map((t) => ({
              id: t.id,
              title: t.title,
              artistName: t.artistName,
              genre: t.genre,
              bpm: t.bpm,
              releaseYear: t.releaseYear,
            })),
          },
          tracks: res.tracks,
        });
      }

      // ── PLAYBACK CONTROL TOOLS ─────────────────────────────────────────────
      case 'play_song': {
        const catalog = await loadLiveCatalog();
        const tid = sanitizeStringArg(args.trackId, 140);
        const query = sanitizeStringArg(args.query, 160);
        let track = tid ? catalog.tracks.find((t) => t.id === tid) : undefined;
        let candidates: Track[] = [];

        if (!track && query) {
          const search = await searchCatalogSongs({ query, limit: 8 });
          candidates = search.tracks;
          track = candidates[0];
        }

        if (!track) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: `Could not find a matching playable track for "${tid || query}".`,
            data: { found: false },
            error: 'Track not found in ChanceTEK One catalog.',
          });
        }

        const queueIds = sanitizeStringArrayArg(args.queueTrackIds, 25, 140);
        const queuedTracks = queueIds
          .map((id) => catalog.tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t && t.id !== track!.id));

        const directive: CopilotPlaybackDirective = {
          id: makeDirectiveId('play_song'),
          type: queuedTracks.length > 0 ? 'play_tracks_sequence' : 'play_song',
          track,
          tracks: queuedTracks.length > 0 ? [track, ...queuedTracks] : [track],
          description: `Play "${track.title}" by ${track.artistName}${queuedTracks.length > 0 ? ` + ${queuedTracks.length} queued` : ''}`,
        };

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Verified & queued playback for "${track.title}" by ${track.artistName}.`,
          data: {
            playing: { id: track.id, title: track.title, artistName: track.artistName, genre: track.genre },
            queuedCount: queuedTracks.length,
          },
          tracks: queuedTracks.length > 0 ? [track, ...queuedTracks] : [track],
          directives: [directive],
        });
      }

      case 'play_album': {
        const catalog = await loadLiveCatalog();
        const albumId = sanitizeStringArg(args.albumId, 140);
        const albumTitle = sanitizeStringArg(args.albumTitle, 140);
        const artistName = sanitizeStringArg(args.artistName, 120);

        let album = albumId ? catalog.albums.find((a) => a.id === albumId) : undefined;
        if (!album && (albumTitle || artistName)) {
          const found = await searchCatalogAlbums({ query: albumTitle, artist: artistName, limit: 3 });
          album = found.albums[0];
        }

        if (!album) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: `Album "${albumTitle || albumId}" was not found in the catalog.`,
            data: { found: false },
            error: 'Album not found.',
          });
        }

        const albumTracks = album.trackIds
          .map((id) => catalog.tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t));

        if (albumTracks.length === 0) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: `Album "${album.title}" has no currently available tracks.`,
            data: { found: false },
            error: 'Album has no available tracks.',
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Started album "${album.title}" by ${album.artistName} (${albumTracks.length} tracks).`,
          data: { album: album.title, artist: album.artistName, trackCount: albumTracks.length },
          tracks: albumTracks,
          albums: [album],
          directives: [
            {
              id: makeDirectiveId('play_album'),
              type: 'play_album',
              albumTitle: album.title,
              track: albumTracks[0],
              tracks: albumTracks,
              description: `Play album "${album.title}" by ${album.artistName}`,
            },
          ],
        });
      }

      case 'play_playlist': {
        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.playlistName, 140),
          },
          actor,
          context
        );

        if (!playlist) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: 'Requested playlist could not be found or is private.',
            data: { found: false },
            error: 'Playlist not found.',
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Started playlist "${playlist.name}" (${playlist.itemCount} items).`,
          data: { playlistId: playlist.id, name: playlist.name, itemCount: playlist.itemCount },
          playlists: [playlist],
          directives: [
            {
              id: makeDirectiveId('play_playlist'),
              type: 'play_playlist',
              playlist,
              playlistId: playlist.id,
              shuffle: Boolean(args.shuffle),
              description: `Play playlist "${playlist.name}"`,
            },
          ],
        });
      }

      case 'pause_playback':
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Paused playback.',
          data: { paused: true },
          directives: [{ id: makeDirectiveId('pause'), type: 'pause_playback', description: 'Pause playback' }],
        });

      case 'resume_playback':
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Resumed playback.',
          data: { resumed: true },
          directives: [{ id: makeDirectiveId('resume'), type: 'resume_playback', description: 'Resume playback' }],
        });

      case 'skip_track':
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Skipped to the next track.',
          data: { skipped: true },
          directives: [{ id: makeDirectiveId('skip'), type: 'skip_track', description: 'Skip to next track' }],
        });

      case 'previous_track':
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Switched to the previous track.',
          data: { previous: true },
          directives: [{ id: makeDirectiveId('prev'), type: 'previous_track', description: 'Previous track' }],
        });

      case 'add_to_queue': {
        const catalog = await loadLiveCatalog();
        const ids = sanitizeStringArrayArg(args.trackIds, 20, 140);
        let tracks = ids
          .map((id) => catalog.tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t));

        const query = sanitizeStringArg(args.query, 160);
        if (tracks.length === 0 && query) {
          const res = await searchCatalogByDescription({
            description: query,
            limit: sanitizeNumberArg(args.limit, 1, 10) || 4,
          });
          tracks = res.tracks;
        }

        if (tracks.length === 0) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: 'No matching catalog tracks found to add to the queue.',
            data: { queuedCount: 0 },
            error: 'No matching tracks found.',
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Added ${tracks.length} track(s) to the playback queue.`,
          data: {
            queuedCount: tracks.length,
            tracks: tracks.map((t) => ({ id: t.id, title: t.title, artistName: t.artistName })),
          },
          tracks,
          directives: [
            {
              id: makeDirectiveId('add_queue'),
              type: 'add_to_queue',
              tracks,
              description: `Queue ${tracks.length} track(s)`,
            },
          ],
        });
      }

      case 'remove_from_queue': {
        const qLen = context?.queue?.length || 0;
        const removeLast = Boolean(args.removeLast);
        const index =
          sanitizeNumberArg(args.index, 0, Math.max(0, qLen)) ??
          (removeLast && qLen > 0 ? qLen - 1 : undefined);
        const trackId = sanitizeStringArg(args.trackId, 140) || undefined;

        if (qLen === 0 && !trackId) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'The playback queue is currently empty.',
            data: { removed: false, queueLength: 0 },
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: removeLast
            ? 'Removed the last song from the queue.'
            : 'Removed the requested song from the queue.',
          data: { removed: true, index, trackId },
          directives: [
            {
              id: makeDirectiveId('remove_queue'),
              type: 'remove_from_queue',
              queueIndex: index,
              trackId,
              description: 'Remove track from queue',
            },
          ],
        });
      }

      case 'clear_queue':
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Cleared the upcoming playback queue.',
          data: { cleared: true },
          directives: [{ id: makeDirectiveId('clear_queue'), type: 'clear_queue', description: 'Clear queue' }],
        });

      case 'repeat_track': {
        const enabled = args.enabled !== false;
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: enabled ? 'Enabled repeat for the current track.' : 'Turned repeat off.',
          data: { repeatMode: enabled ? 'one' : 'off' },
          directives: [
            {
              id: makeDirectiveId('repeat_track'),
              type: enabled ? 'repeat_track' : 'repeat_off',
              repeatMode: enabled ? 'one' : 'off',
              description: enabled ? 'Repeat current track' : 'Turn off repeat',
            },
          ],
        });
      }

      case 'repeat_playlist': {
        const enabled = args.enabled !== false;
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: enabled ? 'Enabled repeat for the playlist/queue.' : 'Turned repeat off.',
          data: { repeatMode: enabled ? 'all' : 'off' },
          directives: [
            {
              id: makeDirectiveId('repeat_playlist'),
              type: enabled ? 'repeat_playlist' : 'repeat_off',
              repeatMode: enabled ? 'all' : 'off',
              description: enabled ? 'Repeat playlist' : 'Turn off repeat',
            },
          ],
        });
      }

      case 'shuffle_playlist': {
        const enabled = args.enabled !== false;
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: enabled ? 'Shuffled playback enabled.' : 'Sequential playback restored.',
          data: { shuffle: enabled },
          directives: [
            {
              id: makeDirectiveId('shuffle'),
              type: 'shuffle_playlist',
              shuffle: enabled,
              description: enabled ? 'Enable shuffle' : 'Disable shuffle',
            },
          ],
        });
      }

      case 'adjust_volume': {
        const currentVol = typeof context?.volume === 'number' ? context.volume : 0.8;
        let targetVol = currentVol;
        if (args.mute === true) {
          targetVol = 0;
        } else if (args.levelPercent !== undefined) {
          const pct = sanitizeNumberArg(args.levelPercent, 0, 100);
          if (pct !== undefined) targetVol = pct / 100;
        } else if (args.deltaPercent !== undefined) {
          const delta = sanitizeNumberArg(args.deltaPercent, -100, 100) || 0;
          targetVol = Math.max(0, Math.min(1, currentVol + delta / 100));
        }

        const pctRounded = Math.round(targetVol * 100);
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Adjusted playback volume to ${pctRounded}%.`,
          data: { volumePercent: pctRounded },
          directives: [
            {
              id: makeDirectiveId('volume'),
              type: 'adjust_volume',
              volume: targetVol,
              description: `Set volume to ${pctRounded}%`,
            },
          ],
        });
      }

      // ── PLAYLIST MANAGEMENT TOOLS ──────────────────────────────────────────
      case 'generate_playlist': {
        const rawSections = Array.isArray(args.sections) ? (args.sections as any[]) : undefined;
        const sections: PlaylistSectionSpec[] | undefined = rawSections
          ?.filter((s) => s && typeof s.label === 'string')
          .slice(0, 6)
          .map((s) => ({
            label: sanitizeStringArg(s.label, 80),
            genres: sanitizeStringArrayArg(s.genres, 5, 40),
            mood: sanitizeStringArg(s.mood, 60) || undefined,
            era: sanitizeStringArg(s.era, 40) || undefined,
            weight: sanitizeNumberArg(s.weight, 0.2, 5) || 1,
          }));

        const visibilityRaw = sanitizeStringArg(args.visibility, 20);
        const visibility =
          visibilityRaw === 'public' || visibilityRaw === 'private' || visibilityRaw === 'unlisted'
            ? visibilityRaw
            : 'private';

        const result = await generateIntelligentPlaylist(
          {
            name: sanitizeStringArg(args.name, 90) || undefined,
            description: sanitizeStringArg(args.description, 300) || undefined,
            genres: sanitizeStringArrayArg(args.genres, 8, 50),
            mood: sanitizeStringArg(args.mood, 80) || undefined,
            era: sanitizeStringArg(args.era, 60) || undefined,
            targetCount: sanitizeNumberArg(args.targetCount, 1, 80),
            targetDurationMinutes: sanitizeNumberArg(args.targetDurationMinutes, 10, 360),
            independentOnly: Boolean(args.independentOnly),
            excludeRecentlyPlayed: Boolean(args.excludeRecentlyPlayed),
            seedArtists: sanitizeStringArrayArg(args.seedArtists, 6, 80),
            sections,
            visibility,
            saveToAccount: actor.authenticated,
          },
          actor,
          context
        );

        const catalog = await loadLiveCatalog();
        const playlistTracks = result.playlist.items
          .map((it) => catalog.tracks.find((t) => t.id === it.mediaId))
          .filter((t): t is Track => Boolean(t));

        const directives: CopilotPlaybackDirective[] = [
          {
            id: makeDirectiveId('sync_playlist'),
            type: 'sync_playlist',
            playlist: result.playlist,
            playlistId: result.playlist.id,
            description: `Sync generated playlist "${result.playlist.name}"`,
          },
        ];

        if (args.startPlaying && result.playlist.items.length > 0) {
          directives.push({
            id: makeDirectiveId('play_generated'),
            type: 'play_playlist',
            playlist: result.playlist,
            playlistId: result.playlist.id,
            description: `Start playing "${result.playlist.name}"`,
          });
        }

        const mins = Math.round(result.actualDurationSeconds / 60);
        return finalize({
          ok: result.playlist.items.length > 0,
          verified: result.playlist.items.length > 0,
          agent,
          summary: `Generated playlist "${result.playlist.name}" with ${result.playlist.itemCount} real catalog tracks (~${mins} min)${result.savedToAccount ? ', saved to your account' : ' (sign in to persist to your account)'}.`,
          data: {
            playlistId: result.playlist.id,
            name: result.playlist.name,
            itemCount: result.playlist.itemCount,
            durationMinutes: mins,
            savedToAccount: result.savedToAccount,
            sections: result.sections,
            catalogLimitationNote: result.catalogLimitationNote,
            tracksPreview: result.playlist.items.slice(0, 8).map((it) => `${it.title} — ${it.artistName}`),
          },
          tracks: playlistTracks,
          playlists: [result.playlist],
          playlistResult: result,
          directives,
        });
      }

      case 'create_playlist':
      case 'save_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to your ChanceTEK One account to save playlists permanently.',
            data: { requiresAuth: true },
            error: 'Authentication required to save playlists.',
          });
        }

        const catalog = await loadLiveCatalog();
        const name = sanitizeStringArg(args.name, 90) || 'My ChanceTEK Session';
        const description =
          sanitizeStringArg(args.description, 320) || 'Created with ChanceTEK One AI Voice Copilot';
        const visibilityRaw = sanitizeStringArg(args.visibility, 20);
        const visibility =
          visibilityRaw === 'public' || visibilityRaw === 'private' || visibilityRaw === 'unlisted'
            ? visibilityRaw
            : 'private';

        // If saving an already-persisted playlist ID, verify and optionally rename
        const existingId = sanitizeStringArg(args.playlistId, 140);
        if (toolName === 'save_playlist' && existingId) {
          const existing = await resolveAccessiblePlaylist({ playlistId: existingId }, actor, context);
          if (existing && canActorEditPlaylist(existing, actor)) {
            const updated: Playlist = {
              ...existing,
              name: args.name ? name : existing.name,
              visibility: args.visibility ? visibility : existing.visibility,
              updatedAt: new Date().toISOString(),
            };
            const saveRes = await upsertServerPlaylist(updated, actor);
            if (saveRes.ok && saveRes.playlist) {
              return finalize({
                ok: true,
                verified: true,
                agent,
                summary: `Saved playlist "${saveRes.playlist.name}" (${saveRes.playlist.itemCount} tracks) to your account.`,
                data: { playlistId: saveRes.playlist.id, name: saveRes.playlist.name, savedToAccount: true },
                playlists: [saveRes.playlist],
                directives: [
                  {
                    id: makeDirectiveId('sync_playlist'),
                    type: 'sync_playlist',
                    playlist: saveRes.playlist,
                    playlistId: saveRes.playlist.id,
                    description: `Sync saved playlist "${saveRes.playlist.name}"`,
                  },
                ],
              });
            }
          }
        }

        const requestedIds = sanitizeStringArrayArg(args.trackIds, 80, 140);
        const useQueue =
          Boolean(args.fromCurrentQueue) ||
          (toolName === 'save_playlist' && requestedIds.length === 0);

        const resolvedTracks: Track[] = [];
        const seen = new Set<string>();

        if (useQueue) {
          if (context?.currentTrack?.id) {
            const ct = catalog.tracks.find((t) => t.id === context.currentTrack!.id);
            if (ct && !seen.has(ct.id)) {
              seen.add(ct.id);
              resolvedTracks.push(ct);
            }
          }
          for (const qItem of context?.queue || []) {
            const qt = catalog.tracks.find((t) => t.id === qItem.id);
            if (qt && !seen.has(qt.id)) {
              seen.add(qt.id);
              resolvedTracks.push(qt);
            }
          }
        }

        for (const id of requestedIds) {
          const t = catalog.tracks.find((tr) => tr.id === id);
          if (t && !seen.has(t.id)) {
            seen.add(t.id);
            resolvedTracks.push(t);
          }
        }

        const playlistId = `pl-ai-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const now = new Date().toISOString();
        const items: PlaylistItem[] = resolvedTracks.map((t, idx) => ({
          id: `pli-${crypto.randomBytes(4).toString('hex')}-${idx}`,
          playlistId,
          mediaId: t.id,
          mediaType: 'music',
          title: t.title,
          artistName: t.artistName,
          coverUrl: t.coverUrl || '/images/genres/rnb-neo-soul.jpg',
          duration: t.duration || 215,
          position: idx,
          addedAt: now,
          audioUrl: t.audioUrl,
          bpm: t.bpm,
          genre: t.genre,
        }));

        const totalDuration = items.reduce((s, it) => s + (it.duration || 0), 0);
        const newPlaylist: Playlist = {
          id: playlistId,
          ownerId: actor.userId,
          ownerName: actor.name || 'ChanceTEK Member',
          ...(actor.email ? { ownerEmail: actor.email } : {}),
          name,
          description,
          type: 'music',
          visibility,
          coverUrl: items[0]?.coverUrl || '/images/genres/rnb-neo-soul.jpg',
          items,
          itemCount: items.length,
          totalDuration,
          createdAt: now,
          updatedAt: now,
          stats: { plays: 0, saves: 0, likes: 0, shares: 0 },
          sharedWith: [],
        };

        const saveRes = await upsertServerPlaylist(newPlaylist, actor);
        if (!saveRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: saveRes.error || 'Failed to save playlist to server.',
            data: { error: saveRes.error },
            error: saveRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Created and saved playlist "${saveRes.playlist.name}" with ${saveRes.playlist.itemCount} track(s).`,
          data: {
            playlistId: saveRes.playlist.id,
            name: saveRes.playlist.name,
            itemCount: saveRes.playlist.itemCount,
            savedToAccount: true,
          },
          tracks: resolvedTracks,
          playlists: [saveRes.playlist],
          playlistResult: {
            playlist: saveRes.playlist,
            actualDurationSeconds: totalDuration,
            savedToAccount: true,
          },
          directives: [
            {
              id: makeDirectiveId('sync_playlist'),
              type: 'sync_playlist',
              playlist: saveRes.playlist,
              playlistId: saveRes.playlist.id,
              description: `Sync new playlist "${saveRes.playlist.name}"`,
            },
          ],
        });
      }

      case 'add_song_to_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to edit your playlists.',
            data: { requiresAuth: true },
            error: 'Authentication required.',
          });
        }

        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.playlistName, 140),
          },
          actor,
          context
        );

        if (!playlist) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: 'Target playlist was not found.',
            data: { found: false },
            error: 'Playlist not found.',
          });
        }

        if (!canActorEditPlaylist(playlist, actor)) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Only the playlist creator or an administrator can modify this playlist.',
            data: { forbidden: true },
            error: 'Permission denied.',
          });
        }

        const catalog = await loadLiveCatalog();
        const ids = sanitizeStringArrayArg(args.trackIds, 20, 140);
        let tracksToAdd = ids
          .map((id) => catalog.tracks.find((t) => t.id === id))
          .filter((t): t is Track => Boolean(t));

        const query = sanitizeStringArg(args.query, 160);
        if (tracksToAdd.length === 0 && query) {
          const search = await searchCatalogByDescription({ description: query, limit: 3 });
          tracksToAdd = search.tracks;
        }

        const existingMediaIds = new Set(playlist.items.map((it) => it.mediaId));
        const freshTracks = tracksToAdd.filter((t) => !existingMediaIds.has(t.id));
        if (freshTracks.length === 0) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'No new matching songs to add (already in playlist or not found).',
            data: { addedCount: 0 },
          });
        }

        const now = new Date().toISOString();
        const nextItems = [
          ...playlist.items,
          ...freshTracks.map((t, offset) => ({
            id: `pli-${crypto.randomBytes(4).toString('hex')}-${playlist.items.length + offset}`,
            playlistId: playlist.id,
            mediaId: t.id,
            mediaType: 'music' as const,
            title: t.title,
            artistName: t.artistName,
            coverUrl: t.coverUrl || '/images/genres/rnb-neo-soul.jpg',
            duration: t.duration || 215,
            position: playlist.items.length + offset,
            addedAt: now,
            audioUrl: t.audioUrl,
            bpm: t.bpm,
            genre: t.genre,
          })),
        ];

        const updated: Playlist = {
          ...playlist,
          items: nextItems,
          itemCount: nextItems.length,
          totalDuration: nextItems.reduce((s, it) => s + (it.duration || 0), 0),
          updatedAt: now,
        };

        const saveRes = await upsertServerPlaylist(updated, actor);
        if (!saveRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: saveRes.error || 'Could not update playlist.',
            data: { error: saveRes.error },
            error: saveRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Added ${freshTracks.length} track(s) to "${saveRes.playlist.name}".`,
          data: {
            playlistId: saveRes.playlist.id,
            addedCount: freshTracks.length,
            totalItems: saveRes.playlist.itemCount,
          },
          tracks: freshTracks,
          playlists: [saveRes.playlist],
          directives: [
            {
              id: makeDirectiveId('sync_playlist'),
              type: 'sync_playlist',
              playlist: saveRes.playlist,
              playlistId: saveRes.playlist.id,
              description: `Sync updated playlist "${saveRes.playlist.name}"`,
            },
          ],
        });
      }

      case 'remove_song_from_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to edit your playlists.',
            data: { requiresAuth: true },
            error: 'Authentication required.',
          });
        }

        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.playlistName, 140),
          },
          actor,
          context
        );

        if (!playlist || !canActorEditPlaylist(playlist, actor)) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: playlist
              ? 'Only the playlist creator or an administrator can remove songs from this playlist.'
              : 'Playlist not found.',
            data: { removed: false },
            error: 'Permission denied or playlist not found.',
          });
        }

        const removeLast = Boolean(args.removeLast);
        const trackId = sanitizeStringArg(args.trackId, 140);
        const trackTitle = norm(sanitizeStringArg(args.trackTitle, 140));

        let nextItems = [...playlist.items];
        let removedTitle = '';

        if (removeLast && nextItems.length > 0) {
          const popped = nextItems.pop();
          removedTitle = popped?.title || 'last song';
        } else if (trackId) {
          const found = nextItems.find((it) => it.mediaId === trackId || it.id === trackId);
          if (found) removedTitle = found.title;
          nextItems = nextItems.filter((it) => it.mediaId !== trackId && it.id !== trackId);
        } else if (trackTitle) {
          const idx = nextItems.findIndex((it) => norm(it.title).includes(trackTitle));
          if (idx >= 0) {
            removedTitle = nextItems[idx].title;
            nextItems.splice(idx, 1);
          }
        }

        if (!removedTitle) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Could not find that track in the playlist.',
            data: { removed: false },
          });
        }

        const reindexed = nextItems.map((it, idx) => ({ ...it, position: idx }));
        const updated: Playlist = {
          ...playlist,
          items: reindexed,
          itemCount: reindexed.length,
          totalDuration: reindexed.reduce((s, it) => s + (it.duration || 0), 0),
          updatedAt: new Date().toISOString(),
        };

        const saveRes = await upsertServerPlaylist(updated, actor);
        if (!saveRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: saveRes.error || 'Failed to update playlist.',
            data: { error: saveRes.error },
            error: saveRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Removed "${removedTitle}" from "${saveRes.playlist.name}".`,
          data: { removedTitle, remainingItems: saveRes.playlist.itemCount },
          playlists: [saveRes.playlist],
          directives: [
            {
              id: makeDirectiveId('sync_playlist'),
              type: 'sync_playlist',
              playlist: saveRes.playlist,
              playlistId: saveRes.playlist.id,
              description: `Sync playlist "${saveRes.playlist.name}"`,
            },
          ],
        });
      }

      case 'reorder_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to reorder your playlists.',
            data: { requiresAuth: true },
            error: 'Authentication required.',
          });
        }

        const playlist = await resolveAccessiblePlaylist(
          { playlistId: sanitizeStringArg(args.playlistId, 140) },
          actor,
          context
        );
        if (!playlist || !canActorEditPlaylist(playlist, actor)) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Playlist not found or you do not have permission to reorder it.',
            data: { reordered: false },
            error: 'Permission denied or playlist not found.',
          });
        }

        const items = [...playlist.items];
        const sortBy = sanitizeStringArg(args.sortBy, 32);
        if (sortBy === 'bpm_asc') {
          items.sort((a, b) => (a.bpm || 96) - (b.bpm || 96));
        } else if (sortBy === 'bpm_desc') {
          items.sort((a, b) => (b.bpm || 96) - (a.bpm || 96));
        } else if (sortBy === 'reverse') {
          items.reverse();
        } else {
          const fromIdx = sanitizeNumberArg(args.fromIndex, 0, Math.max(0, items.length - 1));
          const toIdx = sanitizeNumberArg(args.toIndex, 0, Math.max(0, items.length - 1));
          if (fromIdx !== undefined && toIdx !== undefined && fromIdx !== toIdx) {
            const [moved] = items.splice(fromIdx, 1);
            items.splice(toIdx, 0, moved);
          }
        }

        const reindexed = items.map((it, idx) => ({ ...it, position: idx }));
        const updated: Playlist = {
          ...playlist,
          items: reindexed,
          updatedAt: new Date().toISOString(),
        };

        const saveRes = await upsertServerPlaylist(updated, actor);
        if (!saveRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: saveRes.error || 'Failed to reorder playlist.',
            data: { error: saveRes.error },
            error: saveRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Reordered tracks in "${saveRes.playlist.name}".`,
          data: { playlistId: saveRes.playlist.id, itemCount: saveRes.playlist.itemCount },
          playlists: [saveRes.playlist],
          directives: [
            {
              id: makeDirectiveId('sync_playlist'),
              type: 'sync_playlist',
              playlist: saveRes.playlist,
              playlistId: saveRes.playlist.id,
              description: `Sync reordered playlist "${saveRes.playlist.name}"`,
            },
          ],
        });
      }

      case 'rename_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to rename your playlists.',
            data: { requiresAuth: true },
            error: 'Authentication required.',
          });
        }

        const newName = sanitizeStringArg(args.newName, 90);
        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.currentName, 140),
          },
          actor,
          context
        );

        if (!playlist || !canActorEditPlaylist(playlist, actor) || !newName) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Could not rename playlist (not found or unauthorized).',
            data: { renamed: false },
            error: 'Rename rejected.',
          });
        }

        const oldName = playlist.name;
        const saveRes = await upsertServerPlaylist(
          { ...playlist, name: newName, updatedAt: new Date().toISOString() },
          actor
        );
        if (!saveRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: saveRes.error || 'Failed to rename playlist.',
            data: { error: saveRes.error },
            error: saveRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Renamed playlist "${oldName}" to "${saveRes.playlist.name}".`,
          data: { playlistId: saveRes.playlist.id, oldName, newName: saveRes.playlist.name },
          playlists: [saveRes.playlist],
          directives: [
            {
              id: makeDirectiveId('sync_playlist'),
              type: 'sync_playlist',
              playlist: saveRes.playlist,
              playlistId: saveRes.playlist.id,
              description: `Sync renamed playlist "${saveRes.playlist.name}"`,
            },
          ],
        });
      }

      case 'retrieve_playlist': {
        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.playlistName, 140),
          },
          actor,
          context
        );
        if (!playlist) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'That playlist was not found or is private.',
            data: { found: false },
          });
        }
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Loaded playlist "${playlist.name}" (${playlist.itemCount} items).`,
          data: {
            id: playlist.id,
            name: playlist.name,
            description: playlist.description,
            itemCount: playlist.itemCount,
            visibility: playlist.visibility,
            tracks: playlist.items.slice(0, 20).map((it) => ({
              id: it.mediaId,
              title: it.title,
              artistName: it.artistName,
            })),
          },
          playlists: [playlist],
        });
      }

      case 'delete_playlist': {
        if (!actor.authenticated) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Sign in to delete your playlists.',
            data: { requiresAuth: true },
            error: 'Authentication required.',
          });
        }

        const playlist = await resolveAccessiblePlaylist(
          {
            playlistId: sanitizeStringArg(args.playlistId, 140),
            playlistName: sanitizeStringArg(args.playlistName, 140),
          },
          actor,
          context
        );

        if (!playlist) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Playlist not found.',
            data: { deleted: false },
            error: 'Playlist not found.',
          });
        }

        if (!canActorEditPlaylist(playlist, actor)) {
          return finalize({
            ok: false,
            verified: true,
            agent,
            summary: 'Only the playlist creator or an administrator can delete this playlist.',
            data: { forbidden: true },
            error: 'Permission denied.',
          });
        }

        // Consequential / destructive operation requires explicit human confirmation!
        if (!confirmedDestructive) {
          const { token, expiresAt } = issueConfirmationToken(actor.userId, 'delete_playlist', {
            playlistId: playlist.id,
            playlistName: playlist.name,
          });
          return {
            ok: true,
            verified: false,
            agent,
            summary: `Awaiting confirmation to delete playlist "${playlist.name}".`,
            data: {
              requiresConfirmation: true,
              playlistId: playlist.id,
              playlistName: playlist.name,
            },
            pendingConfirmation: {
              confirmationToken: token,
              toolName: 'delete_playlist',
              actionSummary: `Delete playlist "${playlist.name}" (${playlist.itemCount} tracks)`,
              warning: 'This will remove the saved playlist from your account.',
              args: { playlistId: playlist.id, playlistName: playlist.name },
              expiresAt,
            },
          };
        }

        const delRes = await deleteServerPlaylist(playlist.id, actor, false);
        if (!delRes.ok) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: delRes.error || 'Failed to delete playlist.',
            data: { deleted: false, error: delRes.error },
            error: delRes.error,
          });
        }

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Deleted playlist "${playlist.name}".`,
          data: { deleted: true, playlistId: playlist.id, playlistName: playlist.name },
        });
      }

      // ── USER LIBRARY & PERSONALIZATION TOOLS ───────────────────────────────
      case 'retrieve_favorites': {
        const category = sanitizeStringArg(args.category, 32) || 'all';
        const favs = (context?.favorites || []).filter(
          (f) => category === 'all' || f.category === category
        );
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Retrieved ${favs.length} favorite item(s).`,
          data: { count: favs.length, favorites: favs.slice(0, 25) },
        });
      }

      case 'retrieve_recently_played': {
        const limit = sanitizeNumberArg(args.limit, 1, 25) || 12;
        const recent = (context?.recentlyPlayed || []).slice(0, limit);
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Retrieved ${recent.length} recently played track(s).`,
          data: { count: recent.length, recentlyPlayed: recent },
        });
      }

      case 'retrieve_saved_playlists': {
        const q = norm(sanitizeStringArg(args.query, 120));
        const viewer = actor.authenticated
          ? { userId: actor.userId, email: actor.email, isAdmin: actor.isAdmin }
          : undefined;
        const { playlists } = await listVisibleServerPlaylists(viewer);
        const filtered = q
          ? playlists.filter(
              (p) => norm(p.name).includes(q) || norm(p.description).includes(q)
            )
          : playlists;

        const owned = actor.authenticated
          ? filtered.filter((p) => canActorEditPlaylist(p, actor))
          : [];

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Retrieved ${owned.length} personal playlist(s) and ${filtered.length} visible playlist(s).`,
          data: {
            ownedCount: owned.length,
            visibleCount: filtered.length,
            playlists: filtered.slice(0, 15).map((p) => ({
              id: p.id,
              name: p.name,
              itemCount: p.itemCount,
              ownerName: p.ownerName,
              visibility: p.visibility,
              isOwned: canActorEditPlaylist(p, actor),
            })),
          },
          playlists: filtered.slice(0, 10),
        });
      }

      case 'retrieve_followed_artists': {
        const followed = context?.followedArtists || [];
        const favArtists = (context?.favorites || [])
          .filter((f) => f.category === 'artists')
          .map((f) => f.title || f.artistName || f.id);
        const combined = Array.from(new Set([...followed, ...favArtists])).filter(Boolean);
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Retrieved ${combined.length} followed/favorite artist(s).`,
          data: { count: combined.length, artists: combined },
        });
      }

      case 'retrieve_listening_history': {
        const recent = context?.recentlyPlayed || [];
        const genreCounts = new Map<string, number>();
        const artistCounts = new Map<string, number>();
        for (const item of recent) {
          if (item.genre) genreCounts.set(item.genre, (genreCounts.get(item.genre) || 0) + 1);
          if (item.artistName) artistCounts.set(item.artistName, (artistCounts.get(item.artistName) || 0) + 1);
        }
        const topGenres = Array.from(genreCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([g]) => g);
        const topArtists = Array.from(artistCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([a]) => a);

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Analyzed ${recent.length} recent listening entries.`,
          data: {
            entryCount: recent.length,
            topGenres,
            topArtists,
            recentTracks: recent.slice(0, 12),
          },
        });
      }

      case 'update_listening_preferences': {
        const allowed = context?.longTermPreferences?.allowLearning !== false;
        if (!allowed) {
          return finalize({
            ok: true,
            verified: true,
            agent,
            summary: 'Long-term memory is turned off in your privacy settings, so preferences were only kept for this session.',
            data: { persistedLongTerm: false },
          });
        }
        const genres = sanitizeStringArrayArg(args.genres, 10, 50);
        const artists = sanitizeStringArrayArg(args.artists, 10, 80);
        const vibes = sanitizeStringArrayArg(args.vibes, 10, 50);
        const note = sanitizeStringArg(args.note, 200) || undefined;

        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: 'Updated your ChanceTEK One listening preferences.',
          data: { persistedLongTerm: true, genres, artists, vibes, note },
          memoryUpdates: {
            learnedGenres: genres,
            learnedArtists: artists,
            learnedVibes: vibes,
            explicitFact: note,
          },
        });
      }

      case 'navigate_platform': {
        const dest = sanitizeStringArg(args.destination, 64);
        const allowedRoutes = new Set([
          '/music',
          '/playlists',
          '/radio',
          '/artists',
          '/albums',
          '/library',
          '/djchancemix',
          '/videos',
          '/audiobooks',
          '/producers',
          '/search',
        ]);
        if (!allowedRoutes.has(dest)) {
          return finalize({
            ok: false,
            verified: false,
            agent,
            summary: 'Requested navigation destination is not valid.',
            data: { error: 'INVALID_ROUTE' },
            error: 'Invalid route.',
          });
        }
        return finalize({
          ok: true,
          verified: true,
          agent,
          summary: `Opening ${dest}.`,
          data: { route: dest },
          directives: [
            {
              id: makeDirectiveId('nav'),
              type: 'navigate',
              route: dest,
              description: sanitizeStringArg(args.reason, 120) || `Navigate to ${dest}`,
            },
          ],
        });
      }

      default:
        return finalize({
          ok: false,
          verified: false,
          agent: 'voice_orchestrator',
          summary: `Unsupported tool "${toolName}".`,
          data: { error: 'UNSUPPORTED_TOOL' },
          error: `Unsupported tool: ${toolName}`,
        });
    }
  } catch (err: any) {
    return {
      ok: false,
      verified: false,
      agent,
      summary: `Tool "${toolName}" failed: ${err?.message || 'Unexpected error'}`,
      data: { error: err?.message || 'Tool execution error' },
      error: err?.message || 'Tool execution error',
    };
  }
}

