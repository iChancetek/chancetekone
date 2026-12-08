/**
 * ChanceTEK One — Intelligent Playlist Generation Engine (Playlist Intelligence Agent)
 *
 * Transforms natural conversational descriptions (single vibe, multi-genre blends,
 * duration-targeted sets like "two-hour playlist of upbeat R&B", or multi-act narrative
 * journeys like "40 songs: start with old-school hip-hop, transition into modern R&B,
 * finish with smooth jazz") into sequenced, deduplicated, artist-diversified playlists
 * backed strictly by REAL ChanceTEK One catalog tracks and persisted via playlistStore.ts.
 */

import crypto from 'crypto';
import { Track } from '@/types/media';
import { Playlist, PlaylistItem, PlaylistVisibility } from '@/types/playlist';
import { upsertServerPlaylist } from '@/lib/server/playlistStore';
import { CopilotActor } from '@/lib/voiceCopilot/security';
import {
  diversifyByArtist,
  loadLiveCatalog,
  parseEraRange,
  scoreTrackAgainstQuery,
} from '@/lib/voiceCopilot/catalogIndex';
import { CopilotClientContext, CopilotPlaylistResult } from '@/types/voiceCopilot';

export interface PlaylistSectionSpec {
  label: string;
  genres?: string[];
  mood?: string;
  era?: string;
  weight?: number; // relative share of total tracks
}

export interface GeneratePlaylistInput {
  name?: string;
  description?: string;
  genres?: string[];
  mood?: string;
  era?: string;
  targetCount?: number;
  targetDurationMinutes?: number;
  independentOnly?: boolean;
  excludeRecentlyPlayed?: boolean;
  seedArtists?: string[];
  sections?: PlaylistSectionSpec[];
  visibility?: PlaylistVisibility;
  saveToAccount?: boolean;
}

function norm(s?: string | null): string {
  return (s || '').toLowerCase().trim();
}

function toPlaylistItem(track: Track, playlistId: string, position: number): PlaylistItem {
  return {
    id: `pli-${crypto.randomBytes(5).toString('hex')}-${position}`,
    playlistId,
    mediaId: track.id,
    mediaType: 'music',
    title: track.title,
    artistName: track.artistName,
    coverUrl: track.coverUrl || '/images/genres/rnb-neo-soul.jpg',
    duration: track.duration > 0 ? track.duration : 215,
    position,
    addedAt: new Date().toISOString(),
    audioUrl: track.audioUrl,
    bpm: track.bpm,
    genre: track.genre,
  };
}

function buildSmartPlaylistTitle(input: GeneratePlaylistInput): string {
  if (input.name && input.name.trim()) return input.name.trim().slice(0, 90);
  const parts: string[] = [];
  if (input.mood) {
    parts.push(input.mood.replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  if (input.era) {
    parts.push(input.era.trim());
  }
  if (input.genres && input.genres.length > 0) {
    parts.push(input.genres.slice(0, 2).join(' & '));
  }
  if (input.independentOnly) {
    parts.push('Indie Spotlight');
  }
  if (parts.length === 0) return 'ChanceTEK AI Curated Session';
  return `${parts.slice(0, 3).join(' ')} Mix`.slice(0, 90);
}

/**
 * Smoothly sequences tracks within a section by gentle BPM progression while avoiding
 * consecutive tracks from the same artist.
 */
function sequenceSmoothly(tracks: Track[], direction: 'asc' | 'desc' | 'wave' = 'wave'): Track[] {
  if (tracks.length <= 2) return tracks;
  const sorted = [...tracks].sort((a, b) => {
    const bpmA = a.bpm || 96;
    const bpmB = b.bpm || 96;
    return direction === 'desc' ? bpmB - bpmA : bpmA - bpmB;
  });

  if (direction === 'wave' && sorted.length >= 6) {
    // Warm ramp up -> peak in middle -> smooth glide down
    const half = Math.ceil(sorted.length / 2);
    const rising = sorted.filter((_, idx) => idx % 2 === 0);
    const falling = sorted.filter((_, idx) => idx % 2 === 1).reverse();
    return diversifyByArtist([...rising, ...falling], sorted.length, 4);
  }

  return diversifyByArtist(sorted, sorted.length, 4);
}

export async function generateIntelligentPlaylist(
  input: GeneratePlaylistInput,
  actor: CopilotActor,
  context?: CopilotClientContext
): Promise<CopilotPlaylistResult> {
  const catalog = await loadLiveCatalog();
  const independentNames = new Set(
    catalog.artists.filter((a) => a.isIndependent).map((a) => norm(a.name))
  );

  // Gather personalization signals from permitted context
  const preferredArtists: string[] = [...(input.seedArtists || [])];
  const preferredGenres: string[] = [];
  const recentlyPlayedIds = new Set<string>();

  for (const h of context?.recentlyPlayed || []) {
    if (h.mediaId) recentlyPlayedIds.add(h.mediaId);
    if (h.artistName) preferredArtists.push(h.artistName);
    if (h.genre) preferredGenres.push(h.genre);
  }
  for (const fav of context?.favorites || []) {
    if (fav.artistName) preferredArtists.push(fav.artistName);
    if (fav.genre) preferredGenres.push(fav.genre);
  }
  if (context?.longTermPreferences?.allowLearning) {
    preferredArtists.push(...(context.longTermPreferences.favoriteArtists || []));
    preferredGenres.push(...(context.longTermPreferences.favoriteGenres || []));
  }

  // Determine target count from explicit song count or target duration (~3.7 min avg track)
  const targetDurationSec =
    input.targetDurationMinutes && input.targetDurationMinutes > 0
      ? Math.round(input.targetDurationMinutes * 60)
      : undefined;

  const desiredCount = input.targetCount
    ? Math.max(1, Math.min(80, Math.round(input.targetCount)))
    : targetDurationSec
      ? Math.max(5, Math.min(80, Math.ceil(targetDurationSec / 215)))
      : 15;

  const usedIds = new Set<string>();
  if (input.excludeRecentlyPlayed) {
    for (const id of recentlyPlayedIds) usedIds.add(id);
  }

  const chosenTracks: Track[] = [];
  const sectionSummaries: Array<{ label: string; trackCount: number }> = [];

  if (Array.isArray(input.sections) && input.sections.length > 0) {
    // Multi-act sequenced playlist (e.g. Old-School Hip-Hop -> Modern R&B -> Smooth Jazz)
    const totalWeight = input.sections.reduce((s, sec) => s + (sec.weight || 1), 0);

    for (let i = 0; i < input.sections.length; i++) {
      const sec = input.sections[i];
      const secShare = (sec.weight || 1) / totalWeight;
      const secTarget =
        i === input.sections.length - 1
          ? Math.max(1, desiredCount - chosenTracks.length)
          : Math.max(1, Math.round(desiredCount * secShare));

      const eraRange: { minYear?: number; maxYear?: number } = sec.era ? parseEraRange(sec.era) : {};

      const candidates = catalog.tracks
        .filter((t) => !usedIds.has(t.id))
        .map((t) => ({
          track: t,
          score: scoreTrackAgainstQuery(t, {
            genres: sec.genres,
            mood: sec.mood || input.mood,
            minYear: eraRange.minYear,
            maxYear: eraRange.maxYear,
            independentOnly: input.independentOnly,
            independentNames,
            preferredArtists,
            preferredGenres,
          }),
        }))
        .filter((x) => x.score > -20)
        .sort((a, b) => b.score - a.score);

      const picked = diversifyByArtist(candidates.map((c) => c.track), secTarget, 3);
      const sequenced = sequenceSmoothly(
        picked,
        i === 0 ? 'asc' : i === input.sections.length - 1 ? 'desc' : 'wave'
      );

      for (const t of sequenced) {
        usedIds.add(t.id);
        chosenTracks.push(t);
      }

      sectionSummaries.push({
        label: sec.label,
        trackCount: sequenced.length,
      });
    }
  } else {
    // Unified single-concept or multi-genre blended playlist
    const eraRange: { minYear?: number; maxYear?: number } = input.era ? parseEraRange(input.era) : {};
    const scored = catalog.tracks
      .filter((t) => !usedIds.has(t.id))
      .map((t) => ({
        track: t,
        score: scoreTrackAgainstQuery(t, {
          query: input.description,
          genres: input.genres,
          mood: input.mood,
          minYear: eraRange.minYear,
          maxYear: eraRange.maxYear,
          independentOnly: input.independentOnly,
          independentNames,
          preferredArtists,
          preferredGenres,
        }),
      }))
      .sort((a, b) => b.score - a.score);

    // Prefer strong matches first; if duration/count requires slightly broader matches, include relevant positive-score tracks
    const strong = scored.filter((x) => x.score >= 12);
    const pool = strong.length >= Math.min(desiredCount, 6) ? strong : scored.filter((x) => x.score > -15);

    const maxPerArtist = desiredCount >= 25 ? 4 : 3;
    const picked = diversifyByArtist(pool.map((x) => x.track), desiredCount, maxPerArtist);

    // If duration target was specified, trim or expand gently to get close to targetDurationSec
    let finalList = sequenceSmoothly(picked, 'wave');
    if (targetDurationSec && finalList.length > 0) {
      let runningSec = finalList.reduce((sum, t) => sum + (t.duration || 215), 0);
      if (runningSec > targetDurationSec + 360) {
        const trimmed: Track[] = [];
        let acc = 0;
        for (const t of finalList) {
          if (acc + (t.duration || 215) > targetDurationSec + 180 && trimmed.length >= 3) break;
          trimmed.push(t);
          acc += t.duration || 215;
        }
        finalList = trimmed;
      } else if (runningSec < targetDurationSec - 240) {
        const pickedSet = new Set(finalList.map((t) => t.id));
        for (const cand of pool) {
          if (runningSec >= targetDurationSec) break;
          if (pickedSet.has(cand.track.id)) continue;
          finalList.push(cand.track);
          pickedSet.add(cand.track.id);
          runningSec += cand.track.duration || 215;
        }
      }
    }

    chosenTracks.push(...finalList);
  }

  const actualDurationSeconds = chosenTracks.reduce((sum, t) => sum + (t.duration || 215), 0);

  // Honest catalog inventory reporting — never invent tracks or hide limitations
  const limitations: string[] = [];
  if (input.targetCount && chosenTracks.length < input.targetCount) {
    limitations.push(
      `The ChanceTEK One catalog currently has ${chosenTracks.length} matching tracks for your criteria (you requested ${input.targetCount}), so I included all ${chosenTracks.length} best real matches without fabricating or duplicating songs.`
    );
  }
  if (
    input.targetDurationMinutes &&
    actualDurationSeconds < input.targetDurationMinutes * 60 * 0.8
  ) {
    const mins = Math.round(actualDurationSeconds / 60);
    limitations.push(
      `Your playlist runs about ${mins} minutes across ${chosenTracks.length} real catalog tracks (shorter than your ${input.targetDurationMinutes}-minute goal based on current catalog inventory).`
    );
  }

  const playlistId = `pl-ai-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const title = buildSmartPlaylistTitle(input);
  const now = new Date().toISOString();
  const items = chosenTracks.map((t, idx) => toPlaylistItem(t, playlistId, idx));
  const coverUrl = items[0]?.coverUrl || '/images/genres/rnb-neo-soul.jpg';

  const descriptionParts: string[] = [];
  if (input.description) descriptionParts.push(input.description.trim());
  if (sectionSummaries.length > 0) {
    descriptionParts.push(
      `Sequenced arc: ${sectionSummaries.map((s) => `${s.label} (${s.trackCount})`).join(' → ')}`
    );
  }
  if (descriptionParts.length === 0) {
    descriptionParts.push(`Curated live by ChanceTEK One AI Copilot (${items.length} tracks).`);
  }

  const playlist: Playlist = {
    id: playlistId,
    ownerId: actor.authenticated ? actor.userId : 'guest',
    ownerName: actor.name || 'ChanceTEK Listener',
    ...(actor.email ? { ownerEmail: actor.email } : {}),
    name: title,
    description: descriptionParts.join(' · ').slice(0, 480),
    type: 'music',
    visibility: input.visibility || (actor.authenticated ? 'private' : 'private'),
    coverUrl,
    items,
    itemCount: items.length,
    totalDuration: actualDurationSeconds,
    createdAt: now,
    updatedAt: now,
    stats: { plays: 0, saves: 0, likes: 0, shares: 0 },
    sharedWith: [],
  };

  let savedToAccount = false;
  let finalPlaylist = playlist;

  const shouldPersist = input.saveToAccount !== false && actor.authenticated && items.length > 0;
  if (shouldPersist) {
    const saveResult = await upsertServerPlaylist(playlist, {
      userId: actor.userId,
      email: actor.email,
      isAdmin: actor.isAdmin,
    });
    if (saveResult.ok && saveResult.playlist) {
      savedToAccount = true;
      finalPlaylist = saveResult.playlist;
    }
  }

  return {
    playlist: finalPlaylist,
    targetCount: input.targetCount,
    targetDurationMinutes: input.targetDurationMinutes,
    actualDurationSeconds,
    sections: sectionSummaries.length > 0 ? sectionSummaries : undefined,
    catalogLimitationNote: limitations.length > 0 ? limitations.join(' ') : undefined,
    savedToAccount,
  };
}

