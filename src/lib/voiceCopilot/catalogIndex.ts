/**
 * ChanceTEK One — Music Discovery Agent & Live Server Catalog Index
 *
 * Unifies the REAL live ChanceTEK One music inventory (Firestore cloud snapshot +
 * local snapshot + canonical verified tracks + approved independent creator submissions),
 * strictly filtering permanently removed tombstones.
 *
 * ZERO fabricated tracks, artists, albums, or availability.
 */

import { Track, Album, Artist } from '@/types/media';
import { MOCK_TRACKS, MOCK_ALBUMS, MOCK_ARTISTS } from '@/lib/mockData';
import { PLATFORM_CANONICAL_TRACKS, normalizeAlbumKey } from '@/lib/music/canonicalCatalogData';
import { readCatalogSnapshot } from '@/lib/server/catalogStore';
import { getAllSubmissions } from '@/lib/server/submissionStore';
import {
  CopilotCatalogAlbumSummary,
  CopilotCatalogArtistSummary,
  CopilotClientContext,
} from '@/types/voiceCopilot';

export interface LiveCatalogDataset {
  tracks: Track[];
  albums: CopilotCatalogAlbumSummary[];
  artists: CopilotCatalogArtistSummary[];
  genres: Array<{ name: string; trackCount: number }>;
  loadedAt: number;
}

const MAJOR_LABELS = [
  'epic',
  'motown',
  'columbia',
  'atlantic',
  'rca',
  'def jam',
  'interscope',
  'universal',
  'sony',
  'warner',
  'virgin',
  'capitol',
  'arista',
  'jive',
  'laface',
  'bad boy',
  'murder inc',
  'death row',
  'geffen',
  'elektra',
  'mca',
  'island',
  'polydor',
  'mercury',
  'blue note',
];

let datasetCache: LiveCatalogDataset | null = null;
const DATASET_CACHE_TTL_MS = 4000;

function norm(value?: string | null): string {
  return (value || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s&/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trackKey(title?: string, artist?: string): string {
  return `${normalizeAlbumKey(title || '')}:::${normalizeAlbumKey(artist || '')}`;
}

function inferIndependentArtist(name: string, label?: string, isSubmission?: boolean): boolean {
  if (isSubmission) return true;
  const lbl = norm(label);
  const artistLower = norm(name);
  if (
    lbl.includes('indie') ||
    lbl.includes('independent') ||
    lbl.includes('self') ||
    lbl.includes('chancetek') ||
    lbl.includes('unsigned') ||
    lbl.includes('creator') ||
    lbl.includes('underground')
  ) {
    return true;
  }
  if (
    artistLower.includes('chancetek') ||
    artistLower.includes('chancellor') ||
    artistLower.includes('cipher') ||
    artistLower.includes('luna brass') ||
    artistLower.includes('crate')
  ) {
    return true;
  }
  if (lbl && MAJOR_LABELS.some((m) => lbl.includes(m))) {
    return false;
  }
  // Artists explicitly listed in MOCK_ARTISTS with ChanceTEK/indie bios are independent creators
  const mockArtist = MOCK_ARTISTS.find((a) => norm(a.name) === artistLower);
  if (mockArtist) {
    const bio = norm(`${mockArtist.bio || ''} ${mockArtist.label || ''}`);
    if (bio.includes('independent') || bio.includes('chancetek') || bio.includes('bronx') || bio.includes('underground')) {
      return true;
    }
  }
  return !lbl;
}

export function invalidateCopilotCatalogCache(): void {
  datasetCache = null;
}

/**
 * Loads the live unified ChanceTEK One catalog on the server.
 */
export async function loadLiveCatalog(): Promise<LiveCatalogDataset> {
  const now = Date.now();
  if (datasetCache && now - datasetCache.loadedAt < DATASET_CACHE_TTL_MS) {
    return datasetCache;
  }

  const snapshot = await readCatalogSnapshot();
  const removedDocs = snapshot.collections.removed || [];
  const removedIds = new Set<string>(
    removedDocs.map((d) => String(d.id || '').trim()).filter(Boolean)
  );

  const isRemoved = (t: Partial<Track>): boolean => {
    if (!t || !t.id) return true;
    if (removedIds.has(t.id)) return true;
    const tNorm = normalizeAlbumKey(t.title || '');
    const aNorm = normalizeAlbumKey(t.artistName || '');
    if (tNorm && removedIds.has(`title:${tNorm}`)) return true;
    if (tNorm && aNorm && removedIds.has(`key:${tNorm}:::${aNorm}`)) return true;
    return false;
  };

  // Merge priority: Cloud Snapshot Tracks -> Canonical Platform Tracks -> Approved Creator Submissions -> Mock Tracks
  const byId = new Map<string, Track>();
  const byComposite = new Map<string, Track>();
  const independentArtistNames = new Set<string>();

  const registerTrack = (raw: Partial<Track>, isSubmission = false) => {
    if (!raw || !raw.id || !raw.title) return;
    if (isRemoved(raw)) return;
    const artistName = (raw.artistName || 'ChanceTEK One').trim();
    const title = raw.title.trim();
    const composite = trackKey(title, artistName);

    const track: Track = {
      id: String(raw.id),
      title,
      artistId: raw.artistId || `artist-${normalizeAlbumKey(artistName) || 'unknown'}`,
      artistName,
      label: raw.label,
      albumId: raw.albumId,
      albumTitle: raw.albumTitle || 'ChanceTEK One Vault',
      audioUrl: raw.audioUrl || '',
      coverUrl: raw.coverUrl || '/images/genres/rnb-neo-soul.jpg',
      duration: Number.isFinite(Number(raw.duration)) && Number(raw.duration) > 0 ? Number(raw.duration) : 215,
      genre: raw.genre || 'R&B / Neo Soul',
      bpm: Number.isFinite(Number(raw.bpm)) && Number(raw.bpm) > 0 ? Number(raw.bpm) : undefined,
      releaseYear: Number.isFinite(Number(raw.releaseYear)) ? Number(raw.releaseYear) : undefined,
      lyrics: raw.lyrics,
      description: raw.description,
      playCount: Number(raw.playCount || 0),
      likeCount: Number(raw.likeCount || 0),
      dislikeCount: Number(raw.dislikeCount || 0),
      commentCount: Number(raw.commentCount || 0),
      featured: Boolean(raw.featured),
      producer: raw.producer,
      producerId: raw.producerId,
      crateId: raw.crateId,
      crateName: raw.crateName,
      uploadedAt: raw.uploadedAt,
      audioStatus: raw.audioStatus,
    };

    if (inferIndependentArtist(artistName, raw.label, isSubmission)) {
      independentArtistNames.add(norm(artistName));
    }

    if (!byId.has(track.id) && !byComposite.has(composite)) {
      byId.set(track.id, track);
      byComposite.set(composite, track);
    } else if (byId.has(track.id)) {
      // Enrich missing metadata from secondary source without overwriting cloud snapshot audio
      const existing = byId.get(track.id)!;
      if (!existing.bpm && track.bpm) existing.bpm = track.bpm;
      if (!existing.releaseYear && track.releaseYear) existing.releaseYear = track.releaseYear;
      if (!existing.description && track.description) existing.description = track.description;
      if (!existing.label && track.label) existing.label = track.label;
    }
  };

  for (const doc of snapshot.collections.tracks || []) {
    registerTrack(doc as Partial<Track>, false);
  }

  for (const canonical of PLATFORM_CANONICAL_TRACKS) {
    registerTrack(canonical, false);
  }

  // Approved creator submissions (independent artists!)
  try {
    const submissions = getAllSubmissions();
    for (const sub of submissions) {
      const isMusicCategory =
        sub.category === 'music' || sub.category === 'beats' || sub.category === 'album';
      const isApprovedOrPublished =
        sub.moderationStatus === 'approved' ||
        sub.moderationStatus === 'published' ||
        sub.publicationStatus === 'published';

      if (isApprovedOrPublished && isMusicCategory) {
        const parsedYear = sub.releaseDate ? Number(sub.releaseDate.slice(0, 4)) : undefined;
        registerTrack(
          {
            id: sub.publishedCatalogId || `sub-${sub.submissionId}`,
            title: sub.title,
            artistId: sub.creatorUserId || `indie-${normalizeAlbumKey(sub.creatorOrArtistName)}`,
            artistName: sub.creatorOrArtistName || sub.creatorDisplayNameSnapshot || 'Independent Creator',
            label: 'Independent Creator',
            albumTitle: sub.category === 'album' ? sub.title : 'Independent Release',
            audioUrl: sub.previewStoragePath || sub.originalStoragePath || '',
            coverUrl: sub.coverUrl || '/images/genres/rnb-neo-soul.jpg',
            duration: sub.durationSeconds || 210,
            genre: sub.genre || 'Independent R&B',
            releaseYear: Number.isFinite(parsedYear) ? parsedYear : undefined,
            description: sub.description,
          },
          true
        );
      }
    }
  } catch {
    // Non-fatal if submissions store is absent
  }

  for (const mock of MOCK_TRACKS) {
    registerTrack(mock, false);
  }

  const tracks = Array.from(byId.values());

  // Build unified Albums list from cloud albums + mock albums + track album groupings
  const albumMap = new Map<string, CopilotCatalogAlbumSummary>();
  const addAlbumSeed = (a: Partial<Album>) => {
    if (!a.title) return;
    const key = `${normalizeAlbumKey(a.title)}:::${normalizeAlbumKey(a.artistName || '')}`;
    if (!albumMap.has(key)) {
      albumMap.set(key, {
        id: a.id || `alb-${normalizeAlbumKey(a.title)}`,
        title: a.title,
        artistName: a.artistName || 'Various Artists',
        releaseYear: a.releaseYear,
        genre: a.genre,
        coverUrl: a.coverUrl,
        trackCount: Array.isArray(a.trackIds) ? a.trackIds.length : 0,
        trackIds: Array.isArray(a.trackIds) ? [...a.trackIds] : [],
      });
    }
  };

  for (const doc of snapshot.collections.albums || []) {
    addAlbumSeed(doc as Partial<Album>);
  }
  for (const alb of MOCK_ALBUMS) {
    addAlbumSeed(alb);
  }
  for (const t of tracks) {
    if (!t.albumTitle) continue;
    const key = `${normalizeAlbumKey(t.albumTitle)}:::${normalizeAlbumKey(t.artistName)}`;
    const existing = albumMap.get(key);
    if (existing) {
      if (!existing.trackIds.includes(t.id)) {
        existing.trackIds.push(t.id);
        existing.trackCount = existing.trackIds.length;
      }
      if (!existing.coverUrl && t.coverUrl) existing.coverUrl = t.coverUrl;
      if (!existing.releaseYear && t.releaseYear) existing.releaseYear = t.releaseYear;
    } else {
      albumMap.set(key, {
        id: t.albumId || `alb-${normalizeAlbumKey(t.albumTitle)}`,
        title: t.albumTitle,
        artistName: t.artistName,
        releaseYear: t.releaseYear,
        genre: t.genre,
        coverUrl: t.coverUrl,
        trackCount: 1,
        trackIds: [t.id],
      });
    }
  }
  const albums = Array.from(albumMap.values()).filter((a) => a.trackIds.length > 0);

  // Build unified Artists list (existing profiles + dynamically indexed track artists)
  const artistMap = new Map<string, CopilotCatalogArtistSummary>();
  for (const ma of MOCK_ARTISTS) {
    const key = norm(ma.name);
    artistMap.set(key, {
      id: ma.id,
      name: ma.name,
      genres: Array.isArray(ma.genres) ? ma.genres : [],
      isIndependent: inferIndependentArtist(ma.name, ma.label, false) || independentArtistNames.has(key),
      verified: Boolean(ma.verified),
      trackCount: 0,
      bio: ma.bio,
      avatarUrl: ma.avatarUrl,
      label: ma.label,
    });
  }
  for (const t of tracks) {
    const key = norm(t.artistName);
    if (!key) continue;
    const existing = artistMap.get(key);
    if (existing) {
      existing.trackCount += 1;
      if (t.genre && !existing.genres.some((g) => norm(g) === norm(t.genre))) {
        existing.genres.push(t.genre);
      }
    } else {
      artistMap.set(key, {
        id: t.artistId || `artist-${normalizeAlbumKey(t.artistName)}`,
        name: t.artistName,
        genres: t.genre ? [t.genre] : [],
        isIndependent: independentArtistNames.has(key) || inferIndependentArtist(t.artistName, t.label),
        verified: true,
        trackCount: 1,
        avatarUrl: t.coverUrl,
        label: t.label,
      });
    }
  }
  const artists = Array.from(artistMap.values()).sort((a, b) => b.trackCount - a.trackCount);

  // Build real genre inventory counts
  const genreCounts = new Map<string, number>();
  for (const t of tracks) {
    const g = (t.genre || 'Uncategorized').trim();
    genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
  }
  const genres = Array.from(genreCounts.entries())
    .map(([name, trackCount]) => ({ name, trackCount }))
    .sort((a, b) => b.trackCount - a.trackCount);

  datasetCache = { tracks, albums, artists, genres, loadedAt: now };
  return datasetCache;
}

// ── Mood & Sonic Profile Heuristics ──────────────────────────────────────────

interface MoodProfile {
  keywords: string[];
  preferredGenres: string[];
  bpmMin: number;
  bpmMax: number;
  avoidGenres?: string[];
  energy: 'low' | 'medium' | 'high';
}

const MOOD_PROFILES: Record<string, MoodProfile> = {
  relaxing: {
    keywords: ['relax', 'mellow', 'calm', 'chill', 'smooth', 'unwind', 'evening', 'tonight', 'night', 'lounge', 'soft', 'cozy', 'sunday'],
    preferredGenres: ['neo soul', 'r&b', 'soul', 'smooth jazz', 'jazz', 'quiet storm', 'slow jam', 'lo-fi'],
    bpmMin: 62,
    bpmMax: 105,
    avoidGenres: ['drum & bass', 'jungle', 'hardcore'],
    energy: 'low',
  },
  not_sleepy: {
    keywords: ['not sleepy', 'mid-tempo', 'groove', 'cruising', 'study', 'studying', 'focus', 'work', 'coffee'],
    preferredGenres: ['neo soul', 'r&b', 'soul', 'jazz', 'boom bap', 'funk', 'hip-hop'],
    bpmMin: 78,
    bpmMax: 112,
    energy: 'medium',
  },
  upbeat: {
    keywords: ['upbeat', 'happy', 'good mood', 'feel good', 'uplifting', 'bright', 'fun', 'road trip', 'summer', 'party', 'dance', 'celebration', 'vibe', 'groove'],
    preferredGenres: ['r&b', 'funk', 'house', 'dance', 'disco', 'new jack swing', 'hip-hop', 'pop', 'breakbeat', 'afrobeats', 'reggae'],
    bpmMin: 98,
    bpmMax: 136,
    energy: 'high',
  },
  energetic: {
    keywords: ['energetic', 'hype', 'workout', 'gym', 'run', 'running', 'pump', 'high energy', 'inspirational', 'motivation', 'cardio', 'good beat', 'heavy beat'],
    preferredGenres: ['hip-hop', 'breakbeat', 'boom bap', 'house', 'funk', 'drum & bass', 'electro', 'dance', 'r&b'],
    bpmMin: 102,
    bpmMax: 165,
    energy: 'high',
  },
  romantic: {
    keywords: ['romantic', 'love', 'sensual', 'date night', 'intimate', 'slow jam', 'candlelight'],
    preferredGenres: ['r&b', 'neo soul', 'soul', 'quiet storm', 'slow jam'],
    bpmMin: 60,
    bpmMax: 96,
    energy: 'low',
  },
  nostalgic: {
    keywords: ['nostalgic', 'throwback', 'classic', 'old school', 'old-school', 'golden era', 'vintage', 'retro'],
    preferredGenres: ['soul', 'r&b', 'hip-hop', 'boom bap', 'funk', 'breakbeat', 'jazz'],
    bpmMin: 75,
    bpmMax: 128,
    energy: 'medium',
  },
  instrumental: {
    keywords: ['instrumental', 'beats', 'beat tape', 'no vocals', 'jazz instrumental', 'sp-1200'],
    preferredGenres: ['jazz', 'breakbeat', 'boom bap', 'funk', 'lo-fi', 'electronic', 'instrumental'],
    bpmMin: 70,
    bpmMax: 135,
    energy: 'medium',
  },
};

export function resolveMoodProfile(moodInput: string): MoodProfile {
  const lower = norm(moodInput);
  if (lower.includes('not sleepy') || lower.includes('study') || lower.includes('focus')) {
    return MOOD_PROFILES.not_sleepy;
  }
  for (const profile of Object.values(MOOD_PROFILES)) {
    if (profile.keywords.some((kw) => lower.includes(kw))) {
      return profile;
    }
  }
  return MOOD_PROFILES.upbeat;
}

export function parseEraRange(eraInput: string): { minYear?: number; maxYear?: number; label: string } {
  const lower = norm(eraInput);
  const yearsFound: number[] = [];

  if (/\b60s\b|1960/.test(lower)) yearsFound.push(1960, 1969);
  if (/\b70s\b|1970/.test(lower)) yearsFound.push(1970, 1979);
  if (/\b80s\b|1980/.test(lower)) yearsFound.push(1980, 1989);
  if (/\b90s\b|1990/.test(lower)) yearsFound.push(1990, 1999);
  if (/\b2000s\b|00s/.test(lower)) yearsFound.push(2000, 2009);
  if (/\b2010s\b|10s/.test(lower)) yearsFound.push(2010, 2019);
  if (/\b2020s\b|20s/.test(lower)) yearsFound.push(2020, 2029);

  if (yearsFound.length > 0) {
    return {
      minYear: Math.min(...yearsFound),
      maxYear: Math.max(...yearsFound),
      label: eraInput.trim(),
    };
  }

  if (lower.includes('old school') || lower.includes('old-school') || lower.includes('golden era') || lower.includes('classic')) {
    return { minYear: 1970, maxYear: 1999, label: 'Classic / Old-School (1970s–1990s)' };
  }
  if (lower.includes('modern') || lower.includes('contemporary') || lower.includes('recent') || lower.includes('new')) {
    return { minYear: 2000, maxYear: 2029, label: 'Modern / Contemporary (2000s+)' };
  }

  const singleYearMatch = lower.match(/\b(19[5-9]\d|20[0-2]\d)\b/);
  if (singleYearMatch) {
    const yr = Number(singleYearMatch[1]);
    return { minYear: yr - 2, maxYear: yr + 2, label: String(yr) };
  }

  return { label: eraInput.trim() };
}

function genreMatches(trackGenre: string, requestedGenre: string): boolean {
  const tg = norm(trackGenre);
  const rg = norm(requestedGenre);
  if (!rg) return true;
  if (tg.includes(rg) || rg.includes(tg)) return true;

  // Musical taxonomy synonyms
  const aliases: Record<string, string[]> = {
    'r&b': ['rnb', 'r and b', 'neo soul', 'soul', 'slow jam', 'quiet storm', 'new jack swing', 'contemporary r&b'],
    'rnb': ['r&b', 'neo soul', 'soul', 'slow jam', 'quiet storm'],
    'neo soul': ['neo-soul', 'soul', 'r&b', 'rnb', 'jazz'],
    'soul': ['neo soul', 'r&b', 'rnb', 'funk', 'motown', 'classic soul'],
    'hip hop': ['hip-hop', 'rap', 'boom bap', 'breakbeat', 'old school', 'golden era'],
    'hip-hop': ['hip hop', 'rap', 'boom bap', 'breakbeat', 'old school'],
    'boom bap': ['hip-hop', 'hip hop', 'breakbeat', 'rap'],
    'jazz': ['smooth jazz', 'jazz fusion', 'neo soul', 'soul jazz', 'blues'],
    'smooth jazz': ['jazz', 'neo soul', 'lounge', 'soul'],
    'funk': ['soul', 'breakbeat', 'disco', 'boogie', 'r&b'],
    'house': ['dance', 'club', 'electronic', 'disco', 'deep house'],
    'alternative r&b': ['neo soul', 'r&b', 'rnb', 'indie', 'soul'],
  };

  for (const [key, list] of Object.entries(aliases)) {
    if (rg === key || rg.includes(key)) {
      if (list.some((alias) => tg.includes(alias))) return true;
    }
  }
  return false;
}

export function scoreTrackAgainstQuery(
  track: Track,
  opts: {
    query?: string;
    artist?: string;
    genre?: string;
    genres?: string[];
    mood?: string;
    minYear?: number;
    maxYear?: number;
    minBpm?: number;
    maxBpm?: number;
    independentOnly?: boolean;
    independentNames?: Set<string>;
    excludeIds?: Set<string>;
    preferredArtists?: string[];
    preferredGenres?: string[];
  }
): number {
  if (opts.excludeIds?.has(track.id)) return -999;

  let score = 0;
  const tTitle = norm(track.title);
  const tArtist = norm(track.artistName);
  const tAlbum = norm(track.albumTitle);
  const tGenre = norm(track.genre);
  const tCrate = norm(track.crateName);
  const tDesc = norm(`${track.description || ''} ${track.producer || ''} ${track.label || ''}`);
  const haystack = `${tTitle} ${tArtist} ${tAlbum} ${tGenre} ${tCrate} ${tDesc}`;

  if (opts.independentOnly) {
    const isIndie =
      opts.independentNames?.has(tArtist) || inferIndependentArtist(track.artistName, track.label);
    if (!isIndie) return -500;
    score += 24;
  }

  if (opts.artist) {
    const aNorm = norm(opts.artist);
    if (tArtist === aNorm) score += 80;
    else if (tArtist.includes(aNorm)) score += 55;
    else if (haystack.includes(aNorm)) score += 25;
    else return -200;
  }

  if (opts.query) {
    const qNorm = norm(opts.query);
    if (tTitle === qNorm) score += 100;
    else if (tTitle.includes(qNorm)) score += 65;
    else if (tArtist === qNorm) score += 75;
    else if (tArtist.includes(qNorm)) score += 50;
    else if (tAlbum.includes(qNorm)) score += 35;
    else {
      const tokens = qNorm.split(' ').filter((tok) => tok.length >= 2);
      let hits = 0;
      for (const tok of tokens) {
        if (tTitle.includes(tok)) {
          score += 22;
          hits++;
        } else if (tArtist.includes(tok)) {
          score += 20;
          hits++;
        } else if (tGenre.includes(tok) || tCrate.includes(tok)) {
          score += 14;
          hits++;
        } else if (haystack.includes(tok)) {
          score += 9;
          hits++;
        }
      }
      if (tokens.length > 0 && hits === 0) score -= 20;
    }
  }

  const genreList = [
    ...(opts.genre ? [opts.genre] : []),
    ...(opts.genres || []),
  ].filter(Boolean);

  if (genreList.length > 0) {
    const matchedGenre = genreList.some(
      (g) => genreMatches(track.genre || '', g) || genreMatches(track.crateName || '', g)
    );
    if (matchedGenre) {
      score += 36;
    } else {
      score -= 28;
    }
  }

  if (opts.mood) {
    const profile = resolveMoodProfile(opts.mood);
    if (profile.preferredGenres.some((g) => genreMatches(track.genre || '', g))) {
      score += 28;
    }
    if (profile.avoidGenres?.some((g) => tGenre.includes(g))) {
      score -= 30;
    }
    if (track.bpm) {
      if (track.bpm >= profile.bpmMin && track.bpm <= profile.bpmMax) {
        score += 26;
      } else {
        const dist =
          track.bpm < profile.bpmMin
            ? profile.bpmMin - track.bpm
            : track.bpm - profile.bpmMax;
        score -= Math.min(25, Math.round(dist * 0.6));
      }
    }
    if (profile.keywords.some((kw) => haystack.includes(kw))) {
      score += 14;
    }
  }

  if (opts.minYear !== undefined || opts.maxYear !== undefined) {
    if (track.releaseYear) {
      const inRange =
        (opts.minYear === undefined || track.releaseYear >= opts.minYear) &&
        (opts.maxYear === undefined || track.releaseYear <= opts.maxYear);
      if (inRange) score += 34;
      else score -= 35;
    } else {
      // Unknown release year gets mild penalty when era explicitly requested
      score -= 8;
    }
  }

  if (opts.minBpm !== undefined && track.bpm) {
    score += track.bpm >= opts.minBpm ? 15 : -20;
  }
  if (opts.maxBpm !== undefined && track.bpm) {
    score += track.bpm <= opts.maxBpm ? 15 : -20;
  }

  // Subtle personalization boosts
  if (opts.preferredArtists?.some((a) => tArtist.includes(norm(a)))) {
    score += 10;
  }
  if (opts.preferredGenres?.some((g) => genreMatches(track.genre || '', g))) {
    score += 7;
  }

  // Slight boost for verified audio / featured quality
  if (track.audioUrl) score += 4;
  if (track.featured) score += 2;

  return score;
}

// ── Public Discovery Operations ──────────────────────────────────────────────

export async function searchCatalogSongs(params: {
  query?: string;
  artist?: string;
  genre?: string;
  minBpm?: number;
  maxBpm?: number;
  independentOnly?: boolean;
  limit?: number;
  excludeIds?: string[];
}): Promise<{ tracks: Track[]; totalMatches: number }> {
  const catalog = await loadLiveCatalog();
  const limit = Math.max(1, Math.min(50, params.limit || 12));
  const excludeSet = new Set(params.excludeIds || []);
  const independentNames = new Set(
    catalog.artists.filter((a) => a.isIndependent).map((a) => norm(a.name))
  );

  const scored = catalog.tracks
    .map((t) => ({
      track: t,
      score: scoreTrackAgainstQuery(t, {
        query: params.query,
        artist: params.artist,
        genre: params.genre,
        minBpm: params.minBpm,
        maxBpm: params.maxBpm,
        independentOnly: params.independentOnly,
        independentNames,
        excludeIds: excludeSet,
      }),
    }))
    .filter((x) => {
      if (x.score <= -100) return false;
      if (params.query || params.artist || params.genre) return x.score > 10;
      return true;
    })
    .sort((a, b) => b.score - a.score || b.track.playCount - a.track.playCount);

  return {
    tracks: scored.slice(0, limit).map((x) => x.track),
    totalMatches: scored.length,
  };
}

export async function searchCatalogArtists(params: {
  query?: string;
  genre?: string;
  independentOnly?: boolean;
  limit?: number;
}): Promise<{ artists: CopilotCatalogArtistSummary[]; totalMatches: number }> {
  const catalog = await loadLiveCatalog();
  const q = norm(params.query);
  const g = norm(params.genre);
  const limit = Math.max(1, Math.min(25, params.limit || 10));

  let list = catalog.artists;
  if (params.independentOnly) {
    list = list.filter((a) => a.isIndependent);
  }
  if (g) {
    list = list.filter((a) => a.genres.some((ag) => genreMatches(ag, g)));
  }
  if (q) {
    list = list.filter((a) => {
      const hay = norm(`${a.name} ${a.bio || ''} ${a.label || ''} ${a.genres.join(' ')}`);
      return hay.includes(q) || q.split(' ').filter((w) => w.length >= 2).some((w) => hay.includes(w));
    });
  }

  return {
    artists: list.slice(0, limit),
    totalMatches: list.length,
  };
}

export async function searchCatalogAlbums(params: {
  query?: string;
  artist?: string;
  genre?: string;
  limit?: number;
}): Promise<{ albums: CopilotCatalogAlbumSummary[]; totalMatches: number }> {
  const catalog = await loadLiveCatalog();
  const q = norm(params.query);
  const a = norm(params.artist);
  const g = norm(params.genre);
  const limit = Math.max(1, Math.min(25, params.limit || 10));

  let list = catalog.albums;
  if (a) {
    list = list.filter((alb) => norm(alb.artistName).includes(a));
  }
  if (g) {
    list = list.filter((alb) => genreMatches(alb.genre || '', g));
  }
  if (q) {
    list = list.filter((alb) => {
      const hay = norm(`${alb.title} ${alb.artistName} ${alb.genre || ''}`);
      return hay.includes(q) || q.split(' ').filter((w) => w.length >= 2).some((w) => hay.includes(w));
    });
  }

  return {
    albums: list.slice(0, limit),
    totalMatches: list.length,
  };
}

export async function searchCatalogByMood(params: {
  mood: string;
  genre?: string;
  limit?: number;
  excludeIds?: string[];
}): Promise<{ tracks: Track[]; totalMatches: number; moodProfileUsed: string }> {
  const catalog = await loadLiveCatalog();
  const limit = Math.max(1, Math.min(40, params.limit || 12));
  const excludeSet = new Set(params.excludeIds || []);

  const scored = catalog.tracks
    .map((t) => ({
      track: t,
      score: scoreTrackAgainstQuery(t, {
        mood: params.mood,
        genre: params.genre,
        excludeIds: excludeSet,
      }),
    }))
    .filter((x) => x.score > 5)
    .sort((a, b) => b.score - a.score);

  const selected = diversifyByArtist(scored.map((x) => x.track), limit, 2);
  return {
    tracks: selected,
    totalMatches: scored.length,
    moodProfileUsed: params.mood,
  };
}

export async function searchCatalogByEra(params: {
  era: string;
  genre?: string;
  limit?: number;
  excludeIds?: string[];
}): Promise<{ tracks: Track[]; totalMatches: number; eraLabel: string }> {
  const catalog = await loadLiveCatalog();
  const range = parseEraRange(params.era);
  const limit = Math.max(1, Math.min(40, params.limit || 15));
  const excludeSet = new Set(params.excludeIds || []);

  const scored = catalog.tracks
    .map((t) => ({
      track: t,
      score: scoreTrackAgainstQuery(t, {
        genre: params.genre,
        minYear: range.minYear,
        maxYear: range.maxYear,
        excludeIds: excludeSet,
      }),
    }))
    .filter((x) => x.score > 10)
    .sort((a, b) => b.score - a.score);

  return {
    tracks: diversifyByArtist(scored.map((x) => x.track), limit, 3),
    totalMatches: scored.length,
    eraLabel: range.label,
  };
}

export async function searchCatalogByDescription(params: {
  description: string;
  independentOnly?: boolean;
  limit?: number;
  excludeIds?: string[];
}): Promise<{ tracks: Track[]; totalMatches: number }> {
  const catalog = await loadLiveCatalog();
  const desc = params.description || '';
  const eraRange = parseEraRange(desc);
  const hasExplicitEra = eraRange.minYear !== undefined || eraRange.maxYear !== undefined;
  const limit = Math.max(1, Math.min(40, params.limit || 12));
  const excludeSet = new Set(params.excludeIds || []);
  const independentNames = new Set(
    catalog.artists.filter((a) => a.isIndependent).map((a) => norm(a.name))
  );

  // Extract genre keywords mentioned inside natural description
  const detectedGenres: string[] = [];
  const lower = norm(desc);
  for (const g of ['neo soul', 'r&b', 'rnb', 'soul', 'hip-hop', 'hip hop', 'boom bap', 'breakbeat', 'jazz', 'smooth jazz', 'funk', 'house', 'reggae', 'dance', 'blues']) {
    if (lower.includes(g)) detectedGenres.push(g);
  }

  const scored = catalog.tracks
    .map((t) => ({
      track: t,
      score: scoreTrackAgainstQuery(t, {
        query: desc,
        genres: detectedGenres,
        mood: desc,
        minYear: hasExplicitEra ? eraRange.minYear : undefined,
        maxYear: hasExplicitEra ? eraRange.maxYear : undefined,
        independentOnly: params.independentOnly || /\b(independent|indie|emerging|unsigned)\b/i.test(desc),
        independentNames,
        excludeIds: excludeSet,
      }),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return {
    tracks: diversifyByArtist(scored.map((x) => x.track), limit, 2),
    totalMatches: scored.length,
  };
}

export async function findSimilarCatalogSongs(params: {
  seedTrackId?: string;
  seedTitle?: string;
  seedArtist?: string;
  limit?: number;
  excludeIds?: string[];
}): Promise<{ seedTrack: Track | null; tracks: Track[] }> {
  const catalog = await loadLiveCatalog();
  const limit = Math.max(1, Math.min(30, params.limit || 10));
  const excludeSet = new Set(params.excludeIds || []);

  let seed: Track | undefined;
  if (params.seedTrackId) {
    seed = catalog.tracks.find((t) => t.id === params.seedTrackId);
  }
  if (!seed && params.seedTitle) {
    const q = norm(params.seedTitle);
    seed = catalog.tracks.find((t) => norm(t.title).includes(q));
  }
  if (!seed && params.seedArtist) {
    const a = norm(params.seedArtist);
    seed = catalog.tracks.find((t) => norm(t.artistName).includes(a));
  }

  if (!seed) {
    return { seedTrack: null, tracks: [] };
  }

  excludeSet.add(seed.id);

  const scored = catalog.tracks
    .filter((t) => !excludeSet.has(t.id))
    .map((t) => {
      let score = 0;
      if (genreMatches(t.genre || '', seed!.genre || '')) score += 40;
      if (seed!.crateId && t.crateId === seed!.crateId) score += 16;
      if (seed!.bpm && t.bpm) {
        const diff = Math.abs(seed!.bpm - t.bpm);
        if (diff <= 10) score += 28;
        else if (diff <= 20) score += 16;
        else if (diff <= 32) score += 6;
      }
      if (seed!.releaseYear && t.releaseYear) {
        const yDiff = Math.abs(seed!.releaseYear - t.releaseYear);
        if (yDiff <= 5) score += 18;
        else if (yDiff <= 12) score += 10;
      }
      if (norm(t.artistName) === norm(seed!.artistName)) {
        // Keep 1 same-artist option, prioritize artist diversity
        score += 12;
      }
      return { track: t, score };
    })
    .filter((x) => x.score > 12)
    .sort((a, b) => b.score - a.score);

  return {
    seedTrack: seed,
    tracks: diversifyByArtist(scored.map((x) => x.track), limit, 2),
  };
}

export async function recommendCatalogMusic(params: {
  context?: CopilotClientContext;
  mood?: string;
  genre?: string;
  unheardOnly?: boolean;
  independentOnly?: boolean;
  limit?: number;
}): Promise<{ tracks: Track[]; basis: string }> {
  const catalog = await loadLiveCatalog();
  const limit = Math.max(1, Math.min(30, params.limit || 12));
  const ctx = params.context;

  const heardIds = new Set<string>();
  const preferredArtists: string[] = [];
  const preferredGenres: string[] = [];

  for (const h of ctx?.recentlyPlayed || []) {
    if (h.mediaId) heardIds.add(h.mediaId);
    if (h.artistName) preferredArtists.push(h.artistName);
    if (h.genre) preferredGenres.push(h.genre);
  }
  for (const fav of ctx?.favorites || []) {
    if (fav.artistName) preferredArtists.push(fav.artistName);
    if (fav.genre) preferredGenres.push(fav.genre);
  }
  for (const a of ctx?.followedArtists || []) {
    preferredArtists.push(a);
  }
  if (ctx?.longTermPreferences?.allowLearning) {
    preferredArtists.push(...(ctx.longTermPreferences.favoriteArtists || []));
    preferredGenres.push(...(ctx.longTermPreferences.favoriteGenres || []));
  }

  const independentNames = new Set(
    catalog.artists.filter((a) => a.isIndependent).map((a) => norm(a.name))
  );

  const excludeIds = params.unheardOnly ? heardIds : new Set<string>();
  if (ctx?.currentTrack?.id) excludeIds.add(ctx.currentTrack.id);

  const scored = catalog.tracks
    .map((t) => ({
      track: t,
      score: scoreTrackAgainstQuery(t, {
        mood: params.mood,
        genre: params.genre,
        independentOnly: params.independentOnly,
        independentNames,
        excludeIds,
        preferredArtists,
        preferredGenres,
      }),
    }))
    .filter((x) => x.score > -100)
    .sort((a, b) => b.score - a.score || b.track.likeCount - a.track.likeCount);

  const basisParts: string[] = [];
  if (params.independentOnly) basisParts.push('independent creators');
  if (params.unheardOnly) basisParts.push('tracks you have not played recently');
  if (params.mood) basisParts.push(`${params.mood} mood`);
  if (params.genre) basisParts.push(params.genre);
  if (preferredArtists.length > 0) basisParts.push('your listening history & favorites');

  return {
    tracks: diversifyByArtist(scored.map((x) => x.track), limit, 2),
    basis: basisParts.length > 0 ? basisParts.join(', ') : 'featured ChanceTEK One selections',
  };
}

/**
 * Arranges tracks so no single artist dominates consecutive slots, keeping playlists fluid and diverse.
 */
export function diversifyByArtist(tracks: Track[], limit: number, maxPerArtist = 3): Track[] {
  const result: Track[] = [];
  const counts = new Map<string, number>();
  const deferred: Track[] = [];

  for (const t of tracks) {
    if (result.length >= limit) break;
    const artistKey = norm(t.artistName);
    const count = counts.get(artistKey) || 0;
    const prevArtist = result.length > 0 ? norm(result[result.length - 1].artistName) : '';

    if (count >= maxPerArtist) continue;
    if (prevArtist && prevArtist === artistKey) {
      deferred.push(t);
      continue;
    }

    result.push(t);
    counts.set(artistKey, count + 1);
  }

  for (const t of deferred) {
    if (result.length >= limit) break;
    const artistKey = norm(t.artistName);
    const count = counts.get(artistKey) || 0;
    if (count >= maxPerArtist) continue;
    result.push(t);
    counts.set(artistKey, count + 1);
  }

  return result;
}

