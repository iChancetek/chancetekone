/**
 * ChanceTEK One AI Internet Radio — Chancellor's Music Discovery,
 * Neo Soul / R&B Format Classifier, Weighted Rotation & Commercial Scheduler
 *
 * Connects directly to the existing ChanceTEK One music catalog (`Track[]`)
 * without creating duplicate libraries or copying audio files.
 */

import { Album, Track } from '@/types/media';
import {
  AiRadioConfig,
  EligibleRadioTrack,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  RADIO_STATIONS,
  RadioCommercialSpot,
  RadioStationDefinition,
  RadioStationId,
} from '@/types/aiRadio';

const HISTORY_STORAGE_KEY = 'chancetek_chancellor_radio_history_v1';
const STATION_HISTORY_PREFIX = 'chancetek_chancellor_station_history_v2_';

// ── Recognized Neo Soul / R&B / Soul Artist Directory (Secondary Classifier) ─
// Used ONLY when catalog genre/tag metadata is missing or inconsistent.
const RECOGNIZED_SOUL_RNB_ARTISTS = [
  'janet jackson',
  'luther vandross',
  'avant',
  '112',
  'ashanti',
  'carl thomas',
  'tevin campbell',
  'blackstreet',
  'swv',
  'aaliyah',
  'amerie',
  'lauryn hill',
  'ms. lauryn hill',
  'brownstone',
  'chris brown',
  'mary j. blige',
  'mary j blige',
  'bobby brown',
  'dennis edwards',
  'maxwell',
  'erykah badu',
  "d'angelo",
  'dangelo',
  'jill scott',
  'musiq soulchild',
  'anthony hamilton',
  'sade',
  'alicia keys',
  'usher',
  'toni braxton',
  'boyz ii men',
  'joe',
  'donell jones',
  'jagged edge',
  'dru hill',
  'marvin gaye',
  'stevie wonder',
  'prince',
  'babyface',
  'brian mcknight',
  'tank',
  'tyrese',
  'kem',
  'ledisi',
  'h.e.r.',
  'sza',
  'summer walker',
  'frank ocean',
  'daniel caesar',
  'silk sonic',
  'bruno mars',
  'anderson .paak',
  'miguel',
  'john legend',
  'raphael saadiq',
  'bilal',
  'floetry',
  'angie stone',
  'india.arie',
  'india arie',
  'brandy',
  'monica',
  'tlc',
  'en vogue',
  'xscape',
  'total',
  'faith evans',
  'jodeci',
  'k-ci & jojo',
  'keith sweat',
  'gordon chambers',
  'eric benet',
  'raheem devaughn',
  'lucky daye',
  'ari lennox',
  'jazmine sullivan',
  'snoh aalegra',
  'giveon',
  'brent faiyaz',
  'victoria monet',
  'leon thomas',
  'chaka khan',
  'anita baker',
  'whitney houston',
  'mariah carey',
  'beyonce',
  'beyoncé',
  'solange',
  'keyshia cole',
  'ne-yo',
  'trey songz',
  'mario',
  'omarion',
  'gynuine',
  'ginuwine',
  'jon b',
  'case',
  'next',
  'kehlani',
  'ella mai',
  'jhene aiko',
  'jhené aiko',
  'masego',
  'pj morton',
  'robert glasper',
  'moonchild',
  'hiatus kaiyote',
  'michael jackson',
  'grover washington',
  'isley brothers',
  'earth wind',
  'maze',
  'frankie beverly',
  's.o.s. band',
  'gap band',
  'zapp',
  'new edition',
  'guy',
  'al b. sure',
  'teddy riley',
  'r. kelly',
  'mint condition',
  'tony toni tone',
];

const NON_FORMAT_KEYWORDS = [
  'breakbeat',
  'break beat',
  'break beats',
  'boom bap',
  'hardcore rap',
  'gangsta rap',
  'trap',
  'drill',
  'house',
  'afro house',
  'deep house',
  'edm',
  'techno',
  'trance',
  'dubstep',
  'reggaeton',
  'latin freestyle',
  'freestyle',
  'reggae',
  'dancehall',
  'country',
  'heavy metal',
  'punk rock',
  'hard rock',
  'spoken word',
  'audiobook',
  'podcast',
];

const PURE_HIPHOP_EXCLUDE = /\b(hip[\s-]?hop|rap|boom[\s-]?bap|break[\s-]?beat)\b/i;

export interface FormatClassificationResult {
  eligible: boolean;
  formatTier: EligibleRadioTrack['formatTier'] | 'ineligible';
  confidence: number;
  subgenre: string;
  mood: string;
  energy: 'low' | 'medium' | 'high';
  estimatedBpm: number;
  reason: string;
}

function estimateSoulMetrics(
  genre: string,
  title: string,
  bpm?: number
): { estimatedBpm: number; energy: 'low' | 'medium' | 'high'; mood: string } {
  const combined = `${genre} ${title}`.toLowerCase();
  let estimatedBpm = Number.isFinite(Number(bpm)) && Number(bpm) > 40 ? Math.round(Number(bpm)) : 0;

  if (!estimatedBpm) {
    if (combined.includes('slow') || combined.includes('quiet') || combined.includes('ballad') || combined.includes('rain')) {
      estimatedBpm = 72;
    } else if (combined.includes('neo') || combined.includes('soul')) {
      estimatedBpm = 84;
    } else if (combined.includes('remix') || combined.includes('step') || combined.includes('groove') || combined.includes('too much')) {
      estimatedBpm = 104;
    } else {
      estimatedBpm = 90;
    }
  }

  const energy: 'low' | 'medium' | 'high' =
    estimatedBpm >= 104 ? 'high' : estimatedBpm <= 80 ? 'low' : 'medium';

  const mood =
    energy === 'low'
      ? 'velvet, intimate, late-night soul'
      : energy === 'high'
        ? 'uplifting, rhythmic, smooth groove'
        : 'warm, soulful, silky-smooth';

  return { estimatedBpm, energy, mood };
}

/**
 * Evaluates a ChanceTEK One catalog track against the CHANCETEK ONE AI INTERNET RADIO
 * Neo Soul / R&B programming format using actual metadata first and an approved secondary
 * artist/format classifier when metadata is missing or generic.
 */
export function classifyTrackForNeoSoulRnbRadio(
  track: Track,
  config?: Pick<AiRadioConfig, 'excludedTrackIds' | 'includedTrackIds'>
): FormatClassificationResult {
  const id = track.id || '';
  const title = (track.title || '').trim();
  const artist = (track.artistName || '').trim();
  const album = (track.albumTitle || '').trim();
  const genre = (track.genre || '').trim();
  const rawTags = (track as any).tags || (track as any).moodTags;
  const tags: string[] = Array.isArray(rawTags) ? rawTags : [];
  const crateId = ((track as any).crateId || '').toString().trim().toLowerCase();

  const metrics = estimateSoulMetrics(genre, title, track.bpm);

  // 1. Admin explicit exclusion / inclusion overrides
  if (config?.excludedTrackIds?.includes(id)) {
    return {
      eligible: false,
      formatTier: 'ineligible',
      confidence: 1,
      subgenre: genre || 'Excluded',
      ...metrics,
      reason: 'Excluded by station administrator override.',
    };
  }

  if (config?.includedTrackIds?.includes(id)) {
    return {
      eligible: true,
      formatTier: 'admin-approved',
      confidence: 1,
      subgenre: genre || 'Neo Soul / R&B',
      ...metrics,
      reason: 'Explicitly included in rotation by station administrator.',
    };
  }

  // Never select the Fort Apache Breakbeat anthem or non-music items
  const combinedText = `${title} ${artist} ${album} ${genre} ${tags.join(' ')} ${crateId}`.toLowerCase();
  if (title.toLowerCase().includes('fort apache') || combinedText.includes('break beat')) {
    return {
      eligible: false,
      formatTier: 'ineligible',
      confidence: 0.99,
      subgenre: genre || 'Breakbeat',
      ...metrics,
      reason: 'Breakbeat anthem is outside the Neo Soul / R&B station format.',
    };
  }

  // 2. Primary Metadata Classification (genre, tags, crateId)
  const genreAndTags = `${genre} ${tags.join(' ')} ${crateId}`.toLowerCase();

  if (/\bneo[\s-]?soul\b/.test(genreAndTags)) {
    return {
      eligible: true,
      formatTier: 'neo-soul',
      confidence: 0.98,
      subgenre: 'Neo Soul',
      ...metrics,
      reason: 'Catalog metadata matches Neo Soul format.',
    };
  }

  if (/\b(alternative\s+r&?b|alt[\s-]?r&?b)\b/.test(genreAndTags)) {
    return {
      eligible: true,
      formatTier: 'alt-rnb',
      confidence: 0.95,
      subgenre: 'Alternative R&B',
      ...metrics,
      reason: 'Catalog metadata matches Alternative R&B format.',
    };
  }

  if (/\b(classic\s+r&?b|90s\s+r&?b|old\s+school\s+r&?b|new\s+jack\s+swing|quiet\s+storm)\b/.test(genreAndTags)) {
    return {
      eligible: true,
      formatTier: 'classic-rnb',
      confidence: 0.96,
      subgenre: 'Classic R&B',
      ...metrics,
      reason: 'Catalog metadata matches Classic R&B format.',
    };
  }

  if (/\b(r&b|rnb|r\s*&\s*b|smooth\s+r&?b|contemporary\s+r&?b|slow\s+jam|urban\s+ac)\b/.test(genreAndTags) || crateId === 'rnb-neo-soul') {
    return {
      eligible: true,
      formatTier: 'contemporary-rnb',
      confidence: 0.95,
      subgenre: genre || 'Contemporary R&B',
      ...metrics,
      reason: 'Catalog metadata matches R&B / Neo Soul crate format.',
    };
  }

  if (/\b(soul|soulful|motown|funk\s+soul)\b/.test(genreAndTags) && !/\bcountry\b/.test(genreAndTags)) {
    return {
      eligible: true,
      formatTier: 'soul',
      confidence: 0.93,
      subgenre: genre || 'Soul',
      ...metrics,
      reason: 'Catalog metadata matches Soul format.',
    };
  }

  // 3. Explicit Non-Format Genre Rejection (Hip-Hop, House, Club, EDM, Reggaeton, Rock, Country)
  for (const excluded of NON_FORMAT_KEYWORDS) {
    if (genreAndTags.includes(excluded)) {
      return {
        eligible: false,
        formatTier: 'ineligible',
        confidence: 0.94,
        subgenre: genre || 'Non-Format',
        ...metrics,
        reason: `Genre/tag "${genre || excluded}" is outside the Neo Soul / R&B format.`,
      };
    }
  }
  if (PURE_HIPHOP_EXCLUDE.test(genreAndTags)) {
    return {
      eligible: false,
      formatTier: 'ineligible',
      confidence: 0.92,
      subgenre: genre || 'Hip-Hop',
      ...metrics,
      reason: `Hip-Hop / Rap track excluded from dedicated Neo Soul / R&B rotation.`,
    };
  }

  // 4. Approved Secondary Classification (when metadata is missing or generic like "Pop" / "Urban" / "Music")
  const normArtist = artist.toLowerCase();
  const matchedArtist = RECOGNIZED_SOUL_RNB_ARTISTS.find((known) => normArtist.includes(known));
  if (matchedArtist) {
    const isNeoSoulArtist = /erykah|d'angelo|dangelo|maxwell|jill scott|musiq|lauryn hill|bilal|floetry|angie stone|saadiq|sade|solange|anderson|hiatus|moonchild|ari lennox|lucky daye/.test(
      matchedArtist
    );
    return {
      eligible: true,
      formatTier: isNeoSoulArtist ? 'neo-soul' : 'contemporary-rnb',
      confidence: 0.88,
      subgenre: isNeoSoulArtist ? 'Neo Soul' : 'R&B / Soul',
      ...metrics,
      reason: `Verified Neo Soul / R&B artist classification (${artist}).`,
    };
  }

  return {
    eligible: false,
    formatTier: 'ineligible',
    confidence: 0.85,
    subgenre: genre || 'Unclassified',
    ...metrics,
    reason: 'Metadata does not match Neo Soul or R&B station programming criteria.',
  };
}

/**
 * Resolves a track's release year strictly from verified catalog metadata (track.releaseYear or
 * its linked catalog Album record). Never guesses or fabricates missing years.
 */
export function resolveTrackReleaseYear(
  track: Track,
  albumYearById?: Map<string, number>
): { releaseYear: number | null; yearVerified: boolean } {
  const maxValidYear = new Date().getFullYear() + 1;
  const parseYear = (val: unknown): number | null => {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    const rounded = Math.round(n);
    if (rounded >= 1950 && rounded <= maxValidYear) return rounded;
    return null;
  };

  const fromTrack = parseYear(track.releaseYear ?? (track as any).year);
  if (fromTrack !== null) {
    return { releaseYear: fromTrack, yearVerified: true };
  }

  if (track.albumId && albumYearById) {
    const fromAlbum = parseYear(albumYearById.get(track.albumId));
    if (fromAlbum !== null) {
      return { releaseYear: fromAlbum, yearVerified: true };
    }
  }

  return { releaseYear: null, yearVerified: false };
}

export function buildAlbumYearMap(albums: Album[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const album of albums || []) {
    if (album?.id && Number.isFinite(Number(album.releaseYear))) {
      map.set(album.id, Math.round(Number(album.releaseYear)));
    }
  }
  return map;
}

/**
 * Discovers all eligible Neo Soul / R&B songs directly from the existing ChanceTEK One catalog.
 */
export function discoverEligibleNeoSoulRnbTracks(
  catalogTracks: Track[],
  config?: Pick<AiRadioConfig, 'excludedTrackIds' | 'includedTrackIds'>,
  resolveCover?: (track: Track) => string,
  albumYearById?: Map<string, number>
): EligibleRadioTrack[] {
  const seen = new Set<string>();
  const eligible: EligibleRadioTrack[] = [];

  for (const track of catalogTracks) {
    if (!track || !track.id || !track.title) continue;
    if (!track.audioUrl || track.audioUrl.trim().length === 0) continue;
    if (track.audioStatus === 'needs_review') continue;

    // Deduplicate identical title+artist pairs so rotation never holds duplicates
    const dedupKey = `${track.title.toLowerCase().trim()}:::${(track.artistName || '').toLowerCase().trim()}`;
    if (seen.has(dedupKey)) continue;

    const classification = classifyTrackForNeoSoulRnbRadio(track, config);
    if (!classification.eligible || classification.formatTier === 'ineligible') continue;

    const { releaseYear, yearVerified } = resolveTrackReleaseYear(track, albumYearById);

    seen.add(dedupKey);
    eligible.push({
      id: track.id,
      title: track.title,
      artistName: track.artistName || 'ChanceTEK One Artist',
      albumTitle: track.albumTitle,
      genre: track.genre || classification.subgenre,
      subgenre: classification.subgenre,
      tags: Array.isArray((track as any).tags) ? (track as any).tags : [],
      releaseYear,
      yearVerified,
      duration: Number.isFinite(Number(track.duration)) && Number(track.duration) > 0 ? Number(track.duration) : 210,
      bpm: classification.estimatedBpm,
      energy: classification.energy,
      mood: classification.mood,
      coverUrl: resolveCover ? resolveCover(track) : track.coverUrl || '/images/genres/rnb-neo-soul.jpg',
      audioUrl: track.audioUrl,
      formatTier: classification.formatTier,
      confidence: classification.confidence,
      classificationReason: classification.reason,
    });
  }

  return eligible;
}

/**
 * Filters the discovered Neo Soul / R&B pool for a specific decade-based station while
 * strictly respecting verified release years and suppressing temporarily failing tracks.
 */
export function filterTracksForStation(
  allEligibleTracks: EligibleRadioTrack[],
  stationId: RadioStationId,
  suppressedOrDisabledIds?: Set<string>
): EligibleRadioTrack[] {
  const station = getRadioStationDefinition(stationId);
  return allEligibleTracks.filter((track) => {
    if (suppressedOrDisabledIds?.has(track.id)) return false;

    if (station.requiresVerifiedYear) {
      if (!track.yearVerified || track.releaseYear === null) return false;
      if (station.yearMin !== null && track.releaseYear < station.yearMin) return false;
      if (station.yearMax !== null && track.releaseYear > station.yearMax) return false;
    }

    return true;
  });
}

export function computeStationPoolCounts(
  allEligibleTracks: EligibleRadioTrack[],
  suppressedOrDisabledIds?: Set<string>
): Record<RadioStationId, number> {
  const counts = {} as Record<RadioStationId, number>;
  for (const station of RADIO_STATIONS) {
    counts[station.id] = filterTracksForStation(
      allEligibleTracks,
      station.id,
      suppressedOrDisabledIds
    ).length;
  }
  return counts;
}

/**
 * Dynamically formats the Station Welcome script using the ACTUAL selected track's title
 * and artist — never announcing the illustrative example song unless it is truly playing.
 */
export function formatLiveWelcomeScript(params: {
  template?: string;
  upcomingTrack?: { title: string; artistName: string } | null;
  station?: RadioStationDefinition;
}): string {
  const raw = (params.template || OFFICIAL_RADIO_IDENTITY.initialWelcomeScript).trim();
  const track = params.upcomingTrack;
  const station = params.station || getRadioStationDefinition('all-eras');

  let result = raw;

  // Replace explicit placeholders if administrator used them
  if (track) {
    result = result
      .replace(/\{songTitle\}|\{title\}/gi, track.title)
      .replace(/\{artistName\}|\{artist\}/gi, track.artistName)
      .replace(/\{stationName\}/gi, station.name);

    // Replace illustrative example song ("'Teenage Love Affair' by Alicia Keys") with actual track
    const examplePattern = /['"\u2018\u2019\u201C\u201D]Teenage Love Affair['"\u2018\u2019\u201C\u201D]\s+by\s+Alicia Keys/gi;
    if (examplePattern.test(result)) {
      result = result.replace(examplePattern, `'${track.title}' by ${track.artistName}`);
    } else if (
      !result.toLowerCase().includes(track.title.toLowerCase()) &&
      !raw.includes('{songTitle}') &&
      !raw.includes('{title}')
    ) {
      result = `${result.replace(/\s+$/, '')} Let's ease into the vibe with '${track.title}' by ${track.artistName}.`;
    }
  } else {
    // No track selected yet — strip illustrative example sentence cleanly
    result = result
      .replace(/\s*Let['’]s ease into the vibe with\s+['"\u2018\u2019\u201C\u201D]Teenage Love Affair['"\u2018\u2019\u201C\u201D]\s+by\s+Alicia Keys\.?/gi, '')
      .replace(/\{songTitle\}|\{title\}|\{artistName\}|\{artist\}/gi, '')
      .trim();
  }

  if (
    station.id !== 'all-eras' &&
    !result.toLowerCase().includes(station.shortName.toLowerCase()) &&
    !result.toLowerCase().includes(station.decadeLabel.toLowerCase())
  ) {
    result = result.replace(
      /Neo Soul and R&B/i,
      `${station.shortName} Neo Soul and R&B`
    );
  }

  return result.trim();
}

// ── Persistent Cross-Session Playback History ────────────────────────────────

export interface RadioRotationHistory {
  recentTrackIds: string[];
  recentArtists: string[];
  recentCommercialIds: string[];
}

export function loadStationRotationHistory(stationId: RadioStationId): RadioRotationHistory {
  if (typeof window === 'undefined') {
    return { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] };
  }
  try {
    const key =
      stationId === 'all-eras' ? HISTORY_STORAGE_KEY : `${STATION_HISTORY_PREFIX}${stationId}`;
    const raw = window.localStorage.getItem(key);
    if (!raw) return { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] };
    const parsed = JSON.parse(raw);
    return {
      recentTrackIds: Array.isArray(parsed?.recentTrackIds) ? parsed.recentTrackIds.slice(0, 40) : [],
      recentArtists: Array.isArray(parsed?.recentArtists) ? parsed.recentArtists.slice(0, 20) : [],
      recentCommercialIds: Array.isArray(parsed?.recentCommercialIds)
        ? parsed.recentCommercialIds.slice(0, 12)
        : [],
    };
  } catch {
    return { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] };
  }
}

export function saveStationRotationHistory(
  stationId: RadioStationId,
  history: RadioRotationHistory
): void {
  if (typeof window === 'undefined') return;
  try {
    const key =
      stationId === 'all-eras' ? HISTORY_STORAGE_KEY : `${STATION_HISTORY_PREFIX}${stationId}`;
    window.localStorage.setItem(
      key,
      JSON.stringify({
        recentTrackIds: history.recentTrackIds.slice(0, 40),
        recentArtists: history.recentArtists.slice(0, 20),
        recentCommercialIds: history.recentCommercialIds.slice(0, 12),
      })
    );
  } catch { }
}

export function loadRadioRotationHistory(): RadioRotationHistory {
  return loadStationRotationHistory('all-eras');
}

export function saveRadioRotationHistory(history: RadioRotationHistory): void {
  saveStationRotationHistory('all-eras', history);
}

/**
 * Weighted random next-track selector:
 * - Never alphabetical or chronological
 * - Enforces song cooldown & artist separation whenever pool diversity allows
 * - Rewards smooth BPM/energy transitions between consecutive songs
 */
export function selectNextChancellorTrack(params: {
  pool: EligibleRadioTrack[];
  previousTrack?: EligibleRadioTrack | null;
  recentTrackIds: string[];
  recentArtists: string[];
  queuedIds?: Set<string>;
  stationId?: RadioStationId;
  randomFn?: () => number;
}): EligibleRadioTrack | null {
  const { pool, previousTrack, recentTrackIds, recentArtists, queuedIds, stationId } = params;
  const rand = params.randomFn || Math.random;
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];

  const stationDef = getRadioStationDefinition(stationId || 'all-eras');

  const cooldownWindow = Math.min(Math.max(2, Math.floor(pool.length * 0.6)), 14);
  const recentSongSet = new Set(recentTrackIds.slice(0, cooldownWindow));
  const recentArtistWindow = recentArtists.slice(0, 3).map((a) => a.toLowerCase());
  const immediatePrevArtist = previousTrack?.artistName?.toLowerCase() || recentArtistWindow[0] || '';

  // Filter out tracks already sitting in Up Next queue when possible
  let candidates = pool.filter((t) => !queuedIds?.has(t.id) && t.id !== previousTrack?.id);
  if (candidates.length === 0) {
    candidates = pool.filter((t) => t.id !== previousTrack?.id);
  }
  if (candidates.length === 0) candidates = [...pool];

  // Prefer tracks outside cooldown window
  const freshCandidates = candidates.filter((t) => !recentSongSet.has(t.id));
  if (freshCandidates.length > 0) {
    candidates = freshCandidates;
  }

  // Prefer different artist than the immediately previous track when diverse artists exist
  if (immediatePrevArtist) {
    const distinctArtist = candidates.filter(
      (t) => t.artistName.toLowerCase() !== immediatePrevArtist
    );
    if (distinctArtist.length > 0) {
      candidates = distinctArtist;
    }
  }

  // Compute musical diversity + smooth transition weights
  const weights = candidates.map((track) => {
    let weight = 10;

    // Bonus for core Neo Soul / Classic / Contemporary R&B authenticity (extra Neo Soul priority on 90s-2000s)
    if (track.formatTier === 'neo-soul') weight += stationDef.prioritizeNeoSoul ? 6 : 3;
    else if (track.formatTier === 'contemporary-rnb' || track.formatTier === 'classic-rnb') weight += 3.5;
    else if (track.formatTier === 'soul') weight += stationDef.id === '70s-80s' ? 5 : 2.5;

    // Artist separation penalty if artist appeared in the last 3 songs
    const normArtist = track.artistName.toLowerCase();
    const artistRecencyIdx = recentArtistWindow.indexOf(normArtist);
    if (artistRecencyIdx === 0) weight *= 0.12;
    else if (artistRecencyIdx === 1) weight *= 0.35;
    else if (artistRecencyIdx === 2) weight *= 0.6;

    // Song recency penalty if it was played earlier in session
    const songRecencyIdx = recentTrackIds.indexOf(track.id);
    if (songRecencyIdx >= 0) {
      weight *= Math.max(0.15, (songRecencyIdx + 1) / (recentTrackIds.length + 2));
    }

    // Smooth BPM & energy affinity with previous track for velvety crossfades
    if (previousTrack) {
      const bpmDelta = Math.abs(track.bpm - previousTrack.bpm);
      if (bpmDelta <= 8) weight *= 1.45;
      else if (bpmDelta <= 16) weight *= 1.2;
      else if (bpmDelta >= 32) weight *= 0.7;

      if (track.energy === previousTrack.energy) weight *= 1.15;
    }

    return Math.max(0.05, weight);
  });

  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  let pick = rand() * totalWeight;
  for (let i = 0; i < candidates.length; i++) {
    pick -= weights[i];
    if (pick <= 0) return candidates[i];
  }
  return candidates[candidates.length - 1];
}

/**
 * Dynamically constructs a fresh diverse queue of upcoming Neo Soul / R&B tracks.
 */
export function buildChancellorQueue(params: {
  pool: EligibleRadioTrack[];
  count?: number;
  currentTrack?: EligibleRadioTrack | null;
  recentTrackIds: string[];
  recentArtists: string[];
  existingQueue?: EligibleRadioTrack[];
  stationId?: RadioStationId;
  randomFn?: () => number;
}): EligibleRadioTrack[] {
  const targetCount = Math.min(params.count ?? 6, Math.max(1, params.pool.length));
  const queue: EligibleRadioTrack[] = [...(params.existingQueue || [])];
  const queuedIds = new Set(queue.map((t) => t.id));
  if (params.currentTrack) queuedIds.add(params.currentTrack.id);

  const rollingRecentIds = [...params.recentTrackIds];
  const rollingRecentArtists = [...params.recentArtists];
  let prev: EligibleRadioTrack | null =
    queue.length > 0 ? queue[queue.length - 1] : params.currentTrack || null;

  let guard = 0;
  while (queue.length < targetCount && guard < targetCount * 3) {
    guard++;
    const next = selectNextChancellorTrack({
      pool: params.pool,
      previousTrack: prev,
      recentTrackIds: rollingRecentIds,
      recentArtists: rollingRecentArtists,
      queuedIds,
      stationId: params.stationId,
      randomFn: params.randomFn,
    });
    if (!next) break;
    queue.push(next);
    queuedIds.add(next.id);
    rollingRecentIds.unshift(next.id);
    rollingRecentArtists.unshift(next.artistName);
    prev = next;
  }

  return queue;
}

// ── Automated Commercial Break Scheduler & Spot Rotator ──────────────────────

/**
 * Returns true strictly when a commercial break should fire after a completed song.
 * Default: every 3 completed songs (SONG 1 -> SONG 2 -> SONG 3 -> COMMERCIAL BREAK).
 */
export function shouldTriggerCommercialBreak(
  completedSongsSinceBreak: number,
  config: Pick<AiRadioConfig, 'commercialsEnabled' | 'commercialFrequency'>
): boolean {
  if (!config.commercialsEnabled) return false;
  const freq = Math.max(1, Math.round(config.commercialFrequency || 3));
  return completedSongsSinceBreak >= freq;
}

/**
 * Randomly rotates among approved Station Identification & Commercial spots,
 * avoiding repeating recently aired commercials until the pool refreshes.
 */
export function pickNextApprovedCommercial(
  commercials: RadioCommercialSpot[],
  recentCommercialIds: string[],
  randomFn: () => number = Math.random
): RadioCommercialSpot | null {
  const approved = (commercials || []).filter((c) => c && c.approved && c.script?.trim());
  if (approved.length === 0) return null;
  if (approved.length === 1) return approved[0];

  const cooldown = Math.min(Math.max(1, approved.length - 1), 4);
  const recentSet = new Set(recentCommercialIds.slice(0, cooldown));
  const fresh = approved.filter((c) => !recentSet.has(c.id));
  const candidates = fresh.length > 0 ? fresh : approved;
  const index = Math.floor(randomFn() * candidates.length) % candidates.length;
  return candidates[index];
}

