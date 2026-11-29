/**
 * DJChanceMix — Compliant Audio Source Provider Abstraction
 *
 * Resolves legally authorized audio sources ONLY:
 * 1. ChanceTEK One verified studio catalog & uploaded tracks
 * 2. Local IndexedDB Audio Vault (AudioStorageService)
 * 3. User-imported authorized local audio files (MP3, WAV, AAC, FLAC, M4A, OGG)
 *
 * Strictly enforces copyright & privacy boundaries:
 * - Zero scraping of third-party streaming services (Spotify, Apple Music, YouTube)
 * - Zero DRM bypass
 * - Local files remain strictly client-side in browser memory
 */

import { Track } from '@/types/media';
import { Playlist, PlaylistItem } from '@/types/playlist';
import { DJTrackSource } from '@/types/djchancemix';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { AudioStorageService } from '@/lib/audio/AudioStorageService';
import {
  getAuthenticAudioUrl,
  isVerifiedServerUpload,
  getResilientAudioFallback,
} from '@/lib/music/authenticAudioMap';

export const ALLOWED_LOCAL_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'];
export const MAX_LOCAL_AUDIO_FILE_BYTES = 150 * 1024 * 1024; // 150 MB safe ceiling

const localObjectUrls = new Map<string, string>();
const localFilesRegistry = new Map<string, DJTrackSource>();

const PROXYABLE_AUDIO_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
  '8ofspadesworks.us',
  'www.8ofspadesworks.us',
  'chancetekone.us',
  'www.chancetekone.us',
  'chancetekone.com',
  'www.chancetekone.com',
]);

/**
 * Ensures cross-origin Firebase Storage / CDN audio streams are served through ChanceTEK One's
 * same-origin CORS-safe streaming proxy (`/api/djchancemix/stream`) so Web Audio 32-bit DSP,
 * real PCM BPM/Key analysis, AudioWorklet Touchscreen Scratching, and Dual-Deck Mix Now NEVER fail CORS!
 */
export function toCorsSafeDJAudioUrl(url: string): string {
  const trimmed = (url || '').trim();
  if (
    !trimmed ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) {
      return trimmed;
    }
    if (parsed.protocol === 'https:' && PROXYABLE_AUDIO_HOSTS.has(parsed.hostname.toLowerCase())) {
      return `/api/djchancemix/stream?url=${encodeURIComponent(trimmed)}`;
    }
  } catch {
    // Keep original URL if unparseable
  }

  return trimmed;
}

/**
 * Resolves a playable URL for any DJTrackSource (handles IndexedDB, local File objects, and catalog uploads).
 * Automatically routes cross-origin Firebase Storage / CDN streams through `/api/djchancemix/stream`.
 */
export async function resolveAuthorizedPlayableUrl(track: DJTrackSource): Promise<string> {
  // 1. User-imported local File (zero server upload, 100% private)
  if (track.sourceType === 'local-file' && track.localFile) {
    const existing = localObjectUrls.get(track.id);
    if (existing) return existing;
    const blobUrl = URL.createObjectURL(track.localFile);
    localObjectUrls.set(track.id, blobUrl);
    return blobUrl;
  }

  const rawUrl = (track.audioUrl || '').trim();

  // 2. IndexedDB stored audio blob
  if (rawUrl.startsWith('indexeddb://')) {
    const key = rawUrl.replace('indexeddb://', '').split('?')[0];
    try {
      const url = await AudioStorageService.getAudioUrl(key);
      if (url) return url;
    } catch {
      // fall through to catalog resolution
    }
  }

  // 3. Direct verified server upload or blob URL
  if (rawUrl.startsWith('blob:') || isVerifiedServerUpload(rawUrl)) {
    return toCorsSafeDJAudioUrl(rawUrl);
  }

  // 4. Authentic catalog mapping / resilient fallback
  const authentic = getAuthenticAudioUrl({
    id: track.id,
    title: track.title,
    artistName: track.artistName,
    audioUrl: rawUrl,
  });
  if (authentic) return toCorsSafeDJAudioUrl(authentic);

  if (rawUrl.startsWith('/audio/') || rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return toCorsSafeDJAudioUrl(rawUrl);
  }

  return toCorsSafeDJAudioUrl(
    getResilientAudioFallback({
      id: track.id,
      title: track.title,
      artistName: track.artistName,
      genre: track.genre,
      crateId: track.crateId,
    })
  );
}

/**
 * Converts a ChanceTEK One catalog Track into a DJTrackSource.
 */
export function trackToDJSource(track: Track): DJTrackSource {
  return {
    id: track.id,
    title: track.title,
    artistName: track.artistName,
    albumTitle: track.albumTitle,
    coverUrl: track.coverUrl || '/images/studio_cover.jpg',
    audioUrl: track.audioUrl,
    duration: track.duration || 180,
    genre: track.genre || 'Music',
    bpm: track.bpm,
    crateId: track.crateId,
    sourceType: track.audioUrl?.startsWith('indexeddb://') ? 'indexeddb' : 'catalog',
  };
}

/**
 * Builds a rich multi-artist Studio Mix queue by round-robin interleaving across artists
 * so no single artist (e.g. 19 consecutive Michael Jackson tracks) dominates the default DJ queue.
 */
export function buildDiverseStudioMix(sources: DJTrackSource[], limit = 30): DJTrackSource[] {
  if (sources.length <= 2) return [...sources];

  const byArtist = new Map<string, DJTrackSource[]>();
  for (const track of sources) {
    const key = (track.artistName || 'ChanceTEK One').toLowerCase().trim();
    const list = byArtist.get(key) || [];
    list.push(track);
    byArtist.set(key, list);
  }

  // Sort artist buckets so flagship multi-genre diversity leads naturally (putting non-dominant artists up front too)
  const buckets = Array.from(byArtist.values());
  // Rotate starting offset slightly if a single huge album sits at index 0
  if (buckets.length > 3 && buckets[0].length > 10) {
    const first = buckets.shift()!;
    buckets.splice(Math.min(3, buckets.length), 0, first);
  }

  const interleaved: DJTrackSource[] = [];
  let round = 0;
  while (interleaved.length < limit) {
    let addedInRound = false;
    for (const bucket of buckets) {
      if (round < bucket.length && interleaved.length < limit) {
        interleaved.push(bucket[round]);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
    round++;
  }
  return interleaved;
}

/**
 * Converts music items in a ChanceTEK One Playlist into DJTrackSource[] ready for mixing.
 * Matches by ID, normalized title+artist, direct item audioUrl, or resilient studio stream
 * so NO music track in a playlist is ever silently dropped.
 */
export function playlistToDJSources(playlist: Playlist): DJTrackSource[] {
  const allCatalog = MusicCatalogService.getAllTracks();
  const catalogById = new Map(allCatalog.map((t) => [t.id, t]));
  const norm = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const catalogByTitleArtist = new Map(
    allCatalog.map((t) => [`${norm(t.title)}::${norm(t.artistName)}`, t])
  );
  const catalogByTitle = new Map(allCatalog.map((t) => [norm(t.title), t]));
  const result: DJTrackSource[] = [];

  for (const item of playlist.items || []) {
    if (item.mediaType && item.mediaType !== 'music') continue;

    const catTrack =
      catalogById.get(item.mediaId) ||
      catalogByTitleArtist.get(`${norm(item.title)}::${norm(item.artistName)}`) ||
      catalogByTitle.get(norm(item.title));

    if (catTrack) {
      result.push(trackToDJSource(catTrack));
      continue;
    }

    const fallbackAudio =
      (item.audioUrl && item.audioUrl.trim()) ||
      getAuthenticAudioUrl({
        id: item.mediaId || item.id,
        title: item.title,
        artistName: item.artistName || 'ChanceTEK One',
        audioUrl: item.audioUrl || '',
      }) ||
      getResilientAudioFallback({
        id: item.mediaId || item.id,
        title: item.title,
        artistName: item.artistName || 'ChanceTEK One',
        genre: item.genre || 'Music',
      });

    result.push({
      id: item.mediaId || item.id,
      title: item.title,
      artistName: item.artistName || 'ChanceTEK One',
      coverUrl: item.coverUrl || '/images/studio_cover.jpg',
      audioUrl: fallbackAudio,
      duration: item.duration || 180,
      genre: item.genre || 'Music',
      bpm: item.bpm,
      sourceType: fallbackAudio.startsWith('indexeddb://') ? 'indexeddb' : 'authorized-stream',
    });
  }

  return result;
}

/**
 * Validates and imports user-selected local audio files into the private browser DJ session.
 */
export function importAuthorizedLocalAudioFiles(
  fileList: FileList | File[]
): { imported: DJTrackSource[]; rejected: Array<{ fileName: string; reason: string }> } {
  const imported: DJTrackSource[] = [];
  const rejected: Array<{ fileName: string; reason: string }> = [];

  const files = Array.from(fileList);
  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    const hasAllowedExt = ALLOWED_LOCAL_AUDIO_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
    const isAudioMime = file.type.startsWith('audio/') || hasAllowedExt;

    if (!isAudioMime) {
      rejected.push({
        fileName: file.name,
        reason: `Unsupported file type. Supported: ${ALLOWED_LOCAL_AUDIO_EXTENSIONS.join(', ')}`,
      });
      continue;
    }

    if (file.size > MAX_LOCAL_AUDIO_FILE_BYTES) {
      rejected.push({
        fileName: file.name,
        reason: 'File exceeds the 150 MB browser decoding safety limit.',
      });
      continue;
    }

    // Parse "Artist - Title.mp3" cleanly from filename
    const cleanBase = file.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ').trim();
    const parts = cleanBase.split(/\s+[-–—]\s+/);
    const artistName = parts.length >= 2 ? parts[0].trim() : 'Local Library';
    const title = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : cleanBase;

    const id = `dj-local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const blobUrl = URL.createObjectURL(file);
    localObjectUrls.set(id, blobUrl);

    const source: DJTrackSource = {
      id,
      title: title || file.name,
      artistName,
      albumTitle: 'Authorized Local Audio',
      coverUrl: '/images/genres/rnb-neo-soul.jpg',
      audioUrl: blobUrl,
      duration: 180,
      genre: 'Local Mix',
      sourceType: 'local-file',
      localFile: file,
    };

    localFilesRegistry.set(id, source);
    imported.push(source);
  }

  return { imported, rejected };
}

export function getRegisteredLocalAudioTracks(): DJTrackSource[] {
  return Array.from(localFilesRegistry.values());
}

/**
 * Generates a lightweight deterministic hash string for cache invalidation.
 */
export function hashAudioReference(trackId: string, url: string): string {
  const input = `${trackId}::${url}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `a_${(h >>> 0).toString(36)}`;
}

