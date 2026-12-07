/**
 * ChanceTEK One — 2-Listen Guest Preview Gate for Shared Music & Shared Playlist Links
 *
 * Allows visitors without an account who arrive via a shared music or shared playlist link
 * up to 2 listens, then automatically gates playback and prompts / redirects them to create
 * a free account on the platform:
 * "To continue enjoying music like this, please create an account on the platform."
 *
 * Shared Playlist Rules:
 * - Unauthenticated listeners of a shared playlist get 2 full playlist listens.
 * - During those 2 listens, they also get access to DJChanceMix — strictly scoped to ONLY
 *   the songs belonging to that shared playlist (zero access to other playlists or catalog music).
 * - After 2 listens, they must create an account to continue listening.
 */

export const GUEST_SIGNUP_GATE_MESSAGE =
  'To continue enjoying music like this, please create an account on the platform.';

export const GUEST_SHARED_PLAYLIST_GATE_MESSAGE =
  'You have enjoyed your 2 free listens of this shared playlist. Please create a free account on ChanceTEK One to continue listening and unlock full DJChanceMix access.';

export const MAX_GUEST_SHARED_LISTENS = 2;

export const MAX_GUEST_RADIO_SONGS = 3;

export const GUEST_RADIO_SIGNUP_GATE_MESSAGE =
  'If you want to continue listening to more Neo Soul and R&B music, please create an account on ChanceTEK One.';

export const GUEST_RADIO_SIGNUP_ANNOUNCEMENT =
  "You've been vibing with Chancellor on ChanceTEK One AI Internet Radio. If you want to continue listening to more Neo Soul and R&B music, please create an account on ChanceTEK One. Sign up free right now to keep the music flowing.";

const GUEST_PREVIEW_STORAGE_KEY = 'chancetek_guest_shared_preview_v1';
const GUEST_SHARED_SESSION_KEY = 'chancetek_shared_music_arrival_v1';
const GUEST_PLAYLIST_PREVIEW_STORAGE_KEY = 'chancetek_guest_shared_playlists_v1';
const GUEST_PLAYLIST_SESSION_KEY = 'chancetek_shared_playlist_session_v1';
const GUEST_RADIO_PREVIEW_STORAGE_KEY = 'chancetek_guest_shared_radio_v1';
const GUEST_RADIO_SESSION_KEY = 'chancetek_shared_radio_session_v1';
const GUEST_PREVIEW_EVENT = 'chancetek-guest-preview-updated';

interface StoredGuestPreviewData {
  listenCount: number;
  listenedTrackIds: string[];
  sharedArrival: boolean;
  firstOpenedAt: number;
  lastTrackId?: string;
  limitReachedAt?: number;
}

export interface GuestPreviewState {
  isSharedGuest: boolean;
  listensUsed: number;
  listensRemaining: number;
  limitReached: boolean;
  maxListens: number;
  lastTrackId?: string;
}

interface StoredSharedPlaylistRecord {
  playlistId: string;
  playlistName?: string;
  listenCount: number;
  firstOpenedAt: number;
  lastListenedAt?: number;
  limitReachedAt?: number;
}

interface StoredSharedPlaylistMap {
  activePlaylistId?: string;
  playlists: Record<string, StoredSharedPlaylistRecord>;
}

interface SharedPlaylistSessionState {
  playlistId: string;
  playlistName?: string;
  /** True while a single playlist listen playthrough is currently underway in this browser tab */
  inProgressListen: boolean;
  openedAt: number;
}

export interface SharedPlaylistGuestState {
  playlistId: string;
  playlistName?: string;
  listensUsed: number;
  listensRemaining: number;
  limitReached: boolean;
  maxListens: number;
  inProgressListen: boolean;
}

interface StoredSharedRadioData {
  songsCompleted: number;
  completedTrackIds: string[];
  sharedArrival: boolean;
  stationId?: string;
  firstOpenedAt: number;
  lastSongAt?: number;
  limitReachedAt?: number;
}

export interface SharedRadioGuestState {
  sharedArrival: boolean;
  stationId?: string;
  songsCompleted: number;
  songsRemaining: number;
  maxSongs: number;
  limitReached: boolean;
}

function readStoredData(): StoredGuestPreviewData {
  if (typeof window === 'undefined') {
    return {
      listenCount: 0,
      listenedTrackIds: [],
      sharedArrival: false,
      firstOpenedAt: Date.now(),
    };
  }
  try {
    const raw = window.localStorage.getItem(GUEST_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return {
        listenCount: 0,
        listenedTrackIds: [],
        sharedArrival: false,
        firstOpenedAt: Date.now(),
      };
    }
    const parsed = JSON.parse(raw);
    return {
      listenCount: Math.max(0, Number(parsed?.listenCount) || 0),
      listenedTrackIds: Array.isArray(parsed?.listenedTrackIds) ? parsed.listenedTrackIds : [],
      sharedArrival: Boolean(parsed?.sharedArrival),
      firstOpenedAt: Number(parsed?.firstOpenedAt) || Date.now(),
      lastTrackId: typeof parsed?.lastTrackId === 'string' ? parsed.lastTrackId : undefined,
      limitReachedAt: typeof parsed?.limitReachedAt === 'number' ? parsed.limitReachedAt : undefined,
    };
  } catch {
    return {
      listenCount: 0,
      listenedTrackIds: [],
      sharedArrival: false,
      firstOpenedAt: Date.now(),
    };
  }
}

function writeStoredData(data: StoredGuestPreviewData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_PREVIEW_STORAGE_KEY, JSON.stringify(data));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(GUEST_PREVIEW_EVENT));
  } catch {}
}

function readStoredPlaylists(): StoredSharedPlaylistMap {
  if (typeof window === 'undefined') return { playlists: {} };
  try {
    const raw = window.localStorage.getItem(GUEST_PLAYLIST_PREVIEW_STORAGE_KEY);
    if (!raw) return { playlists: {} };
    const parsed = JSON.parse(raw);
    return {
      activePlaylistId:
        typeof parsed?.activePlaylistId === 'string' ? parsed.activePlaylistId : undefined,
      playlists:
        parsed?.playlists && typeof parsed.playlists === 'object' ? parsed.playlists : {},
    };
  } catch {
    return { playlists: {} };
  }
}

function writeStoredPlaylists(data: StoredSharedPlaylistMap): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_PLAYLIST_PREVIEW_STORAGE_KEY, JSON.stringify(data));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(GUEST_PREVIEW_EVENT));
  } catch {}
}

function readPlaylistSession(): SharedPlaylistSessionState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(GUEST_PLAYLIST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.playlistId === 'string' && parsed.playlistId) {
      return {
        playlistId: parsed.playlistId,
        playlistName: typeof parsed.playlistName === 'string' ? parsed.playlistName : undefined,
        inProgressListen: Boolean(parsed.inProgressListen),
        openedAt: Number(parsed.openedAt) || Date.now(),
      };
    }
  } catch {}
  return null;
}

function writePlaylistSession(session: SharedPlaylistSessionState | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!session) {
      window.sessionStorage.removeItem(GUEST_PLAYLIST_SESSION_KEY);
    } else {
      window.sessionStorage.setItem(GUEST_PLAYLIST_SESSION_KEY, JSON.stringify(session));
    }
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(GUEST_PREVIEW_EVENT));
  } catch {}
}

/**
 * Records that the current browser visitor arrived via a shared music link.
 */
export function markSharedMusicArrival(trackId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      GUEST_SHARED_SESSION_KEY,
      JSON.stringify({
        active: true,
        trackId: trackId || '',
        openedAt: Date.now(),
      })
    );
  } catch {}

  const current = readStoredData();
  writeStoredData({
    ...current,
    sharedArrival: true,
    lastTrackId: trackId || current.lastTrackId,
  });
}

/**
 * Records that an unauthenticated guest arrived via a shared playlist link.
 * Locks DJChanceMix guest access strictly to this shared playlist's songs until sign-up.
 */
export function markSharedPlaylistArrival(playlistId: string, playlistName?: string): void {
  if (typeof window === 'undefined' || !playlistId) return;
  const cleanId = playlistId.trim();
  if (!cleanId) return;

  const existingSession = readPlaylistSession();
  writePlaylistSession({
    playlistId: cleanId,
    playlistName: playlistName || existingSession?.playlistName,
    inProgressListen:
      existingSession?.playlistId === cleanId ? existingSession.inProgressListen : false,
    openedAt:
      existingSession?.playlistId === cleanId ? existingSession.openedAt : Date.now(),
  });

  const store = readStoredPlaylists();
  const prev = store.playlists[cleanId];
  store.activePlaylistId = cleanId;
  store.playlists[cleanId] = {
    playlistId: cleanId,
    playlistName: playlistName || prev?.playlistName,
    listenCount: prev ? Math.max(0, prev.listenCount) : 0,
    firstOpenedAt: prev?.firstOpenedAt || Date.now(),
    lastListenedAt: prev?.lastListenedAt,
    limitReachedAt: prev?.limitReachedAt,
  };
  writeStoredPlaylists(store);
}

/**
 * Returns the active shared playlist ID for an unauthenticated guest, if any.
 */
export function getActiveSharedPlaylistId(): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const params = new URLSearchParams(window.location.search || '');
    const urlPl = params.get('playlist')?.trim();
    const isSharedFlag = params.get('shared') === '1' || params.get('from') === 'shared';
    if (urlPl && isSharedFlag) return urlPl;

    const pathname = window.location.pathname || '';
    const plMatch = pathname.match(/^\/playlists\/([^/?#]+)/);
    if (plMatch && plMatch[1]) {
      return decodeURIComponent(plMatch[1]);
    }
  } catch {}

  const session = readPlaylistSession();
  if (session?.playlistId) return session.playlistId;

  const store = readStoredPlaylists();
  return store.activePlaylistId || null;
}

/**
 * Returns true if the current unauthenticated visitor has an active shared playlist preview session.
 */
export function isSharedPlaylistGuestSession(playlistId?: string): boolean {
  if (typeof window === 'undefined') return false;
  const activeId = getActiveSharedPlaylistId();
  if (!activeId) return false;
  if (playlistId) return activeId === playlistId;
  return true;
}

/**
 * Returns the live 2-listen status for a specific shared playlist.
 */
export function getSharedPlaylistPreviewState(playlistId: string): SharedPlaylistGuestState {
  const cleanId = (playlistId || '').trim();
  const store = readStoredPlaylists();
  const rec = cleanId ? store.playlists[cleanId] : undefined;
  const session = readPlaylistSession();
  const listensUsed = Math.max(0, rec?.listenCount || 0);
  const inProgressListen = Boolean(
    cleanId && session?.playlistId === cleanId && session.inProgressListen
  );

  return {
    playlistId: cleanId,
    playlistName: rec?.playlistName || (session?.playlistId === cleanId ? session.playlistName : undefined),
    listensUsed,
    listensRemaining: Math.max(0, MAX_GUEST_SHARED_LISTENS - listensUsed),
    limitReached: listensUsed >= MAX_GUEST_SHARED_LISTENS && !inProgressListen,
    maxListens: MAX_GUEST_SHARED_LISTENS,
    inProgressListen,
  };
}

/**
 * Authorizes starting or continuing a shared playlist listen for an unauthenticated guest.
 *
 * - If a listen of this playlist is already in progress in this tab (e.g., advancing to track 2
 *   or switching from `/playlists/[id]` into DJChanceMix during Listen #1), it continues freely
 *   without burning an extra listen!
 * - Otherwise consumes 1 of the 2 allowed listens.
 * - Once 2 listens have completed, returns `{ allowed: false, limitReached: true }`.
 */
export function beginSharedPlaylistListen(
  playlistId: string,
  playlistName?: string
): {
  allowed: boolean;
  consumedNewListen: boolean;
  listensUsed: number;
  listensRemaining: number;
  limitReached: boolean;
} {
  const cleanId = (playlistId || '').trim();
  if (!cleanId) {
    return {
      allowed: false,
      consumedNewListen: false,
      listensUsed: MAX_GUEST_SHARED_LISTENS,
      listensRemaining: 0,
      limitReached: true,
    };
  }

  const store = readStoredPlaylists();
  const prev = store.playlists[cleanId] || {
    playlistId: cleanId,
    playlistName,
    listenCount: 0,
    firstOpenedAt: Date.now(),
  };
  const session = readPlaylistSession();

  // Continuing an already-authorized listen session of this exact shared playlist
  if (session?.playlistId === cleanId && session.inProgressListen && prev.listenCount <= MAX_GUEST_SHARED_LISTENS) {
    return {
      allowed: true,
      consumedNewListen: false,
      listensUsed: prev.listenCount,
      listensRemaining: Math.max(0, MAX_GUEST_SHARED_LISTENS - prev.listenCount),
      limitReached: false,
    };
  }

  // Already used both allowed listens -> require account creation!
  if (prev.listenCount >= MAX_GUEST_SHARED_LISTENS) {
    return {
      allowed: false,
      consumedNewListen: false,
      listensUsed: prev.listenCount,
      listensRemaining: 0,
      limitReached: true,
    };
  }

  const nextCount = prev.listenCount + 1;
  store.activePlaylistId = cleanId;
  store.playlists[cleanId] = {
    ...prev,
    playlistName: playlistName || prev.playlistName,
    listenCount: nextCount,
    lastListenedAt: Date.now(),
    limitReachedAt: nextCount >= MAX_GUEST_SHARED_LISTENS ? Date.now() : prev.limitReachedAt,
  };
  writeStoredPlaylists(store);

  writePlaylistSession({
    playlistId: cleanId,
    playlistName: playlistName || prev.playlistName,
    inProgressListen: true,
    openedAt: session?.playlistId === cleanId ? session.openedAt : Date.now(),
  });

  return {
    allowed: true,
    consumedNewListen: true,
    listensUsed: nextCount,
    listensRemaining: Math.max(0, MAX_GUEST_SHARED_LISTENS - nextCount),
    limitReached: false,
  };
}

/**
 * Marks the current playthrough of a shared playlist as finished.
 * After Listen #1 completes, the guest can start Listen #2.
 * After Listen #2 completes, `limitReached` becomes `true` and account creation is required.
 */
export function completeSharedPlaylistListen(playlistId: string): SharedPlaylistGuestState {
  const cleanId = (playlistId || '').trim();
  const session = readPlaylistSession();
  if (cleanId && session?.playlistId === cleanId && session.inProgressListen) {
    writePlaylistSession({
      ...session,
      inProgressListen: false,
    });
  }
  return getSharedPlaylistPreviewState(cleanId);
}

/**
 * Returns true if the current unauthenticated visitor arrived via a shared music link.
 */
export function isSharedMusicGuestSession(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const search = window.location.search || '';
    const pathname = window.location.pathname || '';
    if (
      pathname.startsWith('/share/track/') ||
      search.includes('shared=1') ||
      search.includes('from=shared')
    ) {
      return true;
    }
  } catch {}

  try {
    const rawSession = window.sessionStorage.getItem(GUEST_SHARED_SESSION_KEY);
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      if (parsed?.active) return true;
    }
  } catch {}

  return readStoredData().sharedArrival;
}

/**
 * Returns the live 2-listen guest preview gate status for single shared tracks.
 */
export function getGuestPreviewState(): GuestPreviewState {
  const data = readStoredData();
  const isSharedGuest = isSharedMusicGuestSession();
  const listensUsed = Math.max(0, data.listenCount);
  const listensRemaining = Math.max(0, MAX_GUEST_SHARED_LISTENS - listensUsed);
  return {
    isSharedGuest,
    listensUsed,
    listensRemaining,
    limitReached: listensUsed >= MAX_GUEST_SHARED_LISTENS,
    maxListens: MAX_GUEST_SHARED_LISTENS,
    lastTrackId: data.lastTrackId,
  };
}

/**
 * Attempts to consume 1 of the visitor's 2 allowed guest preview listens (single shared track).
 * Returns `{ allowed: true }` for listens 1 and 2; `{ allowed: false }` once 2 listens are exhausted.
 */
export function consumeGuestPreviewListen(trackId: string): {
  allowed: boolean;
  listensUsed: number;
  listensRemaining: number;
  justReachedLimit: boolean;
} {
  const data = readStoredData();
  if (data.listenCount >= MAX_GUEST_SHARED_LISTENS) {
    return {
      allowed: false,
      listensUsed: data.listenCount,
      listensRemaining: 0,
      justReachedLimit: false,
    };
  }

  const nextCount = data.listenCount + 1;
  const nextList = [...data.listenedTrackIds.slice(-9), trackId];
  const justReachedLimit = nextCount >= MAX_GUEST_SHARED_LISTENS;

  writeStoredData({
    ...data,
    sharedArrival: true,
    listenCount: nextCount,
    listenedTrackIds: nextList,
    lastTrackId: trackId,
    limitReachedAt: justReachedLimit ? Date.now() : data.limitReachedAt,
  });

  return {
    allowed: true,
    listensUsed: nextCount,
    listensRemaining: Math.max(0, MAX_GUEST_SHARED_LISTENS - nextCount),
    justReachedLimit,
  };
}

/**
 * Clears ALL guest preview session flags (track, shared playlist, and AI Internet Radio)
 * once a visitor signs in or creates an account.
 */
export function clearGuestSharedSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(GUEST_SHARED_SESSION_KEY);
  } catch {}
  try {
    window.sessionStorage.removeItem(GUEST_PLAYLIST_SESSION_KEY);
  } catch {}
  try {
    window.sessionStorage.removeItem(GUEST_RADIO_SESSION_KEY);
  } catch {}
  try {
    window.localStorage.removeItem(GUEST_PREVIEW_STORAGE_KEY);
  } catch {}
  try {
    window.localStorage.removeItem(GUEST_PLAYLIST_PREVIEW_STORAGE_KEY);
  } catch {}
  try {
    window.localStorage.removeItem(GUEST_RADIO_PREVIEW_STORAGE_KEY);
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(GUEST_PREVIEW_EVENT));
  } catch {}
}

// ── Shared AI Internet Radio 3-Song Guest Preview Gate ───────────────────────

function readStoredRadioData(): StoredSharedRadioData {
  if (typeof window === 'undefined') {
    return {
      songsCompleted: 0,
      completedTrackIds: [],
      sharedArrival: false,
      firstOpenedAt: Date.now(),
    };
  }
  try {
    const raw = window.localStorage.getItem(GUEST_RADIO_PREVIEW_STORAGE_KEY);
    if (!raw) {
      return {
        songsCompleted: 0,
        completedTrackIds: [],
        sharedArrival: false,
        firstOpenedAt: Date.now(),
      };
    }
    const parsed = JSON.parse(raw);
    return {
      songsCompleted: Math.max(0, Number(parsed?.songsCompleted) || 0),
      completedTrackIds: Array.isArray(parsed?.completedTrackIds) ? parsed.completedTrackIds : [],
      sharedArrival: Boolean(parsed?.sharedArrival),
      stationId: typeof parsed?.stationId === 'string' ? parsed.stationId : undefined,
      firstOpenedAt: Number(parsed?.firstOpenedAt) || Date.now(),
      lastSongAt: typeof parsed?.lastSongAt === 'number' ? parsed.lastSongAt : undefined,
      limitReachedAt: typeof parsed?.limitReachedAt === 'number' ? parsed.limitReachedAt : undefined,
    };
  } catch {
    return {
      songsCompleted: 0,
      completedTrackIds: [],
      sharedArrival: false,
      firstOpenedAt: Date.now(),
    };
  }
}

function writeStoredRadioData(data: StoredSharedRadioData): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GUEST_RADIO_PREVIEW_STORAGE_KEY, JSON.stringify(data));
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent(GUEST_PREVIEW_EVENT));
  } catch {}
}

/**
 * Records that an unauthenticated guest arrived via a shared AI Internet Radio link.
 */
export function markSharedRadioArrival(stationId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      GUEST_RADIO_SESSION_KEY,
      JSON.stringify({
        active: true,
        stationId: stationId || 'all-eras',
        openedAt: Date.now(),
      })
    );
  } catch {}

  const current = readStoredRadioData();
  writeStoredRadioData({
    ...current,
    sharedArrival: true,
    stationId: stationId || current.stationId || 'all-eras',
  });
}

/**
 * Returns the live 3-song guest preview state for ChanceTEK One AI Internet Radio.
 */
export function getSharedRadioPreviewState(): SharedRadioGuestState {
  const data = readStoredRadioData();
  let sessionShared = false;
  if (typeof window !== 'undefined') {
    try {
      const search = window.location.search || '';
      if (search.includes('shared=1') || search.includes('from=shared')) {
        sessionShared = true;
      } else {
        const raw = window.sessionStorage.getItem(GUEST_RADIO_SESSION_KEY);
        if (raw && JSON.parse(raw)?.active) sessionShared = true;
      }
    } catch {}
  }

  const songsCompleted = Math.max(0, data.songsCompleted);
  const songsRemaining = Math.max(0, MAX_GUEST_RADIO_SONGS - songsCompleted);
  return {
    sharedArrival: data.sharedArrival || sessionShared,
    stationId: data.stationId,
    songsCompleted,
    songsRemaining,
    maxSongs: MAX_GUEST_RADIO_SONGS,
    limitReached: songsCompleted >= MAX_GUEST_RADIO_SONGS,
  };
}

/**
 * Increments the unauthenticated guest's completed song counter on AI Internet Radio.
 * After 3 completed songs, `limitReached` becomes `true` and DJ Chancellor announces
 * that creating a free ChanceTEK One account is required to keep listening.
 */
export function recordGuestRadioSongCompleted(
  trackId?: string,
  stationId?: string
): SharedRadioGuestState {
  const data = readStoredRadioData();
  const nextCount = Math.min(MAX_GUEST_RADIO_SONGS, data.songsCompleted + 1);
  const nextIds = trackId
    ? [...data.completedTrackIds.slice(-9), trackId]
    : data.completedTrackIds;
  const reached = nextCount >= MAX_GUEST_RADIO_SONGS;

  writeStoredRadioData({
    ...data,
    sharedArrival: true,
    stationId: stationId || data.stationId || 'all-eras',
    songsCompleted: nextCount,
    completedTrackIds: nextIds,
    lastSongAt: Date.now(),
    limitReachedAt: reached ? data.limitReachedAt || Date.now() : data.limitReachedAt,
  });

  return getSharedRadioPreviewState();
}

/**
 * Subscribes to real-time updates to guest preview count across components and tabs.
 */
export function subscribeGuestPreview(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener(GUEST_PREVIEW_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(GUEST_PREVIEW_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

/**
 * Builds the automatic sign-up redirect URL preserving shared track, playlist, or AI Radio context.
 */
export function buildGuestSignupRedirectUrl(
  trackId?: string,
  playlistId?: string,
  returnTo?: 'djchancemix' | 'playlist' | 'radio',
  stationId?: string
): string {
  const params = new URLSearchParams();
  params.set('from', 'shared');
  if (trackId) params.set('track', trackId);
  if (playlistId) params.set('playlist', playlistId);
  if (returnTo) params.set('returnTo', returnTo);
  if (stationId) params.set('station', stationId);
  return `/signup?${params.toString()}`;
}
