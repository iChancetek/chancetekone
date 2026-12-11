'use client';

/**
 * ChanceTEK One AI Internet Radio — Chancellor Broadcast Engine (Pro Mobile PWA & Zero-Gap Edition)
 *
 * Autonomous dual-deck radio broadcast engine engineered for:
 * - Uninterrupted Mobile PWA background playback on iOS (Safari / Home Screen PWA) & Android:
 *   * Native OS `<audio>` playback path on mobile/touch/PWA devices (never silenced by iOS AudioContext suspension!)
 *   * Synchronous gesture unlocking of Deck A, Deck B, AND Chancellor Voice audio inside Power ON
 *   * `visibilitychange` / `pageshow` / `pagehide` / `pause` background continuity guards + MediaSession lock screen
 *   * Native `audio.timeupdate` + wall-clock crossfade scheduling (immune to background timer throttling)
 * - Continuous 15-Second DJ Mix & Blend between songs (S-curve equal-power crossfade + desktop Bass-Swap EQ)
 * - ZERO Pauses or Quiet Moments:
 *   * Pre-buffers the next track 28s early on the standby deck (0ms blend start at 15s remaining)
 *   * Pre-synthesizes the Commercial Break + pre-loads Song 4 28s before Song 3 ends
 *   * Starts commercials immediately at 0ms as Song 3 ends, and blends Song 4 in seamlessly on `onNearEnd`
 *   * Ducks music smoothly underneath selective DJ intros (zero dead air!)
 * - Automatic Playback Failure Detection & Intelligent Recovery + Decade-Based Stations
 */

import {
  AiRadioConfig,
  BroadcastLogEntry,
  BroadcastPhase,
  ChancellorBroadcastSnapshot,
  CommercialDailyBriefingPayload,
  DEFAULT_AI_RADIO_CONFIG,
  EligibleRadioTrack,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  PlaybackRecoveryEvent,
  RadioCommercialSpot,
  RadioStationId,
  TtsMetricsSnapshot,
  VerifiedDailyBriefingReport,
  VerifiedEntertainmentHeadline,
  VerifiedEntertainmentReport,
  VerifiedWeatherReport,
} from '@/types/aiRadio';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { AudioStorageService } from '@/lib/audio/AudioStorageService';
import { getAuthenticAudioUrl } from '@/lib/music/authenticAudioMap';
import { toCorsSafeDJAudioUrl } from '@/lib/djchancemix/audioSourceProvider';
import {
  buildAlbumYearMap,
  buildChancellorQueue,
  computeStationPoolCounts,
  discoverEligibleNeoSoulRnbTracks,
  filterTracksForStation,
  formatLiveWelcomeScript,
  loadStationRotationHistory,
  pickNextApprovedCommercial,
  RadioRotationHistory,
  saveStationRotationHistory,
  shouldTriggerCommercialBreak,
} from './chancellorCatalogIntelligence';
import { shouldIncludeDailyBriefingInBreak } from './dailyBriefingFormatter';
import {
  dataUriToBlobUrl,
  getMobileSilentKeepaliveBlobUrl,
  isChancellorVoiceActive,
  isChancellorVoiceUserPaused,
  keepChancellorVoiceAliveInBackground,
  pauseChancellorVoice,
  playChancellorAudioOrFallback,
  resumeChancellorVoice,
  setChancellorVoiceVolume,
  stopChancellorVoice,
  unlockChancellorAudioInGesture,
} from './chancellorVoicePlayer';
import {
  clearGuestSharedSession,
  getSharedRadioPreviewState,
  GUEST_RADIO_SIGNUP_ANNOUNCEMENT,
  GUEST_RADIO_SIGNUP_GATE_MESSAGE,
  MAX_GUEST_RADIO_SONGS,
  recordGuestRadioSongCompleted,
} from '@/lib/auth/guestPreviewGate';

const LISTENER_PREFS_KEY = 'chancetek_ai_radio_listener_prefs_v1';
const ZERO_SPECTRUM = new Array<number>(24).fill(0);
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const STALL_FAILURE_MS = 10_500;
const BUFFER_NOTICE_MS = 3_500;
const TTS_FETCH_TIMEOUT_MS = 28_000;
const RECOVERY_TTS_COOLDOWN_MS = 180_000;
const PRELOAD_LEAD_SECONDS = 45;
const COMMERCIAL_OUTRO_BLEND_SEC = 2.4;

export interface ListenerRadioPrefs {
  location: string;
  weatherEnabled: boolean;
  entertainmentEnabled: boolean;
  stationId: RadioStationId;
}

interface MusicDeck {
  id: 'A' | 'B';
  audio: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  bassEqNode: BiquadFilterNode | null;
  gainNode: GainNode | null;
  track: EligibleRadioTrack | null;
  loadedUrl: string;
  gainValue: number;
  autoplayUnlocked: boolean;
}

interface PreloadedStandbyTrack {
  forActiveTrackId: string;
  deckId: 'A' | 'B';
  track: EligibleRadioTrack;
  playableUrl: string;
}

interface PreparedCommercialBreak {
  forTrackId: string;
  stationId: RadioStationId;
  spot: RadioCommercialSpot | null;
  upcomingTrack: EligibleRadioTrack | null;
  upcomingPlayableUrl: string | null;
  script: string;
  audioUrl: string | null;
  predecodedBlobUrl: string | null;
  modelUsed: string | null;
  ttsError: string | null;
  includeWeather: boolean;
  weatherReport: VerifiedWeatherReport | null;
  entertainmentItem: VerifiedEntertainmentHeadline | null;
  dailyBriefing: CommercialDailyBriefingPayload | null;
}

interface ActiveCrossfadeState {
  token: number;
  outDeckId: 'A' | 'B';
  inDeckId: 'A' | 'B';
  outTrack: EligibleRadioTrack | null;
  inTrack: EligibleRadioTrack;
  startedAtMs: number;
  durationMs: number;
  xfadeSec: number;
}

type SnapshotListener = (snap: ChancellorBroadcastSnapshot) => void;

function isAppleIOSDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
  );
}

/**
 * Detects iOS Safari, iPadOS, Android mobile browsers, and standalone installed PWAs.
 * On these devices, keeping HTMLAudioElement in the native OS AVPlayer / MediaPlayer pipeline
 * (without hijacking via Web Audio createMediaElementSource) guarantees audio NEVER stops
 * when locking the screen, switching apps, or switching browser tabs!
 */
function isMobilePwaOrTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS = isAppleIOSDevice();
  const isAndroid = /Android/i.test(ua);
  const isMobileUa = /Mobile|Mobi|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isCoarseMobileViewport =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.innerWidth || 9999, window.screen?.width || 9999) <= 1024;
  const isStandalonePwa =
    Boolean((navigator as any).standalone) ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);
  return isIOS || isAndroid || isMobileUa || isCoarseMobileViewport || isStandalonePwa;
}

class ChancellorBroadcastEngine {
  private config: AiRadioConfig = { ...DEFAULT_AI_RADIO_CONFIG };
  private listenerPrefs: ListenerRadioPrefs = {
    location: '',
    weatherEnabled: true,
    entertainmentEnabled: true,
    stationId: 'all-eras',
  };

  private historyByStation: Record<RadioStationId, RadioRotationHistory> = {
    'all-eras': { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] },
    '70s-80s': { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] },
    '90s-2000s': { recentTrackIds: [], recentArtists: [], recentCommercialIds: [] },
  };

  private activeStationId: RadioStationId = 'all-eras';
  private allEligiblePool: EligibleRadioTrack[] = [];
  private eligiblePool: EligibleRadioTrack[] = [];
  private stationPoolCounts: Record<RadioStationId, number> = {
    'all-eras': 0,
    '70s-80s': 0,
    '90s-2000s': 0,
  };
  private upNext: EligibleRadioTrack[] = [];
  private recentlyPlayed: EligibleRadioTrack[] = [];
  private currentTrack: EligibleRadioTrack | null = null;
  private broadcastLog: BroadcastLogEntry[] = [];

  // Power & Broadcast State (defaults OFF — never auto-restarts on reload)
  private listenerPowerOn = false;
  private phase: BroadcastPhase = 'off';
  private volume = 0.85;
  private isMuted = false;
  private duckMultiplier = 1; // Smoothly ducks music under live DJ voiceovers (1.0 -> 0.28 -> 1.0)
  private completedSongsSinceBreak = 0;
  private totalSongsPlayed = 0;
  private totalCommercialBreaks = 0;
  private chancellorSpeaking = false;
  private chancellorScript = '';
  private chancellorSegmentLabel = 'Standby';
  private activeCommercialTitle: string | null = null;
  private weatherReport: VerifiedWeatherReport | null = null;
  private entertainmentReport: VerifiedEntertainmentReport | null = null;
  private lastEntertainmentIdx = -1;
  private dailyBriefingReport: VerifiedDailyBriefingReport | null = null;
  private dailyBriefingFetchedAtMs = 0;
  private lastNationalNewsIdx = -1;
  private pendingStationNotice: string | null = null;
  private statusNotice: string | null = null;
  private errorMessage: string | null = null;

  // TTS Real Operational Telemetry (live announcements only — never previews)
  private ttsMetrics: TtsMetricsSnapshot = {
    serviceStatus: 'ready',
    activeVoice: DEFAULT_AI_RADIO_CONFIG.chancellorVoice,
    voiceSpeed: DEFAULT_AI_RADIO_CONFIG.chancellorVoiceSpeed,
    lastModelUsed: null,
    lastGeneratedText: null,
    lastGeneratedAt: null,
    lastSuccessAt: null,
    lastError: null,
    announcementsGenerated: 0,
    announcementsPlayed: 0,
    announcementFailures: 0,
    welcomeStatus: 'approved',
    djStatus: 'idle',
  };

  // Automatic Failure Detection & Suppression State
  private suppressedTracks = new Map<string, { until: number; failureCount: number }>();
  private suppressedAudioUrls = new Map<string, number>();
  private adminDisabledTrackIds = new Set<string>();
  private currentTrackRetries = new Map<string, number>();
  private recentRecoveryEvents: PlaybackRecoveryEvent[] = [];
  private lastRecoveryTtsAt = 0;
  private lastAnnouncedTrackId: string | null = null;

  // Proactive Zero-Gap Pre-Buffering & Pre-Synthesis State
  private preloadedNext: PreloadedStandbyTrack | null = null;
  private preloadNextInFlightForId: string | null = null;
  private preparedBreak: PreparedCommercialBreak | null = null;
  private prepareBreakInFlightForId: string | null = null;
  private prepareBreakPromise: Promise<void> | null = null;
  private preparedSongIntro: { forTrackId: string; body: any; predecodedBlobUrl?: string | null } | null = null;
  private prepareSongIntroForId: string | null = null;
  private prepareSongIntroPromise: Promise<any | null> | null = null;
  private preparedGuestGateAudio: {
    script: string;
    audioUrl: string | null;
    predecodedBlobUrl: string | null;
    modelUsed: string | null;
  } | null = null;
  private prepareGuestGatePromise: Promise<void> | null = null;
  private listenerAuthenticated = true;
  private activeCrossfade: ActiveCrossfadeState | null = null;

  // Real-Time Stall & Progress Watchdog
  private lastObservedCurrentTime = -1;
  private lastProgressChangeMs = 0;

  // Dual-Deck Audio & Desktop Web Audio Mastering Graph
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private voicePocketEq: BiquadFilterNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private webAudioActive = false;
  private nativeMobileAudioMode = false;
  private iosNativeAudioMode = false;

  private decks: Record<'A' | 'B', MusicDeck> | null = null;
  private activeDeckId: 'A' | 'B' = 'A';
  private voiceUsingActiveDeck = false;

  // Session & Concurrency Guards
  private sessionToken = 0;
  private trackCompletionLocked = false;
  private crossfadeInProgress = false;
  private crossfadeSkippedForTrackId: string | null = null;
  private recoveryInProgress = false;
  private consecutiveErrors = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private bgResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private duckAnimTimer: ReturnType<typeof setTimeout> | null = null;
  private externalPauseHook: (() => void) | null = null;
  private listeners = new Set<SnapshotListener>();
  private catalogUnsub: (() => void) | null = null;
  private visibilityBound = false;
  private booted = false;

  public registerExternalPauseHook(fn: () => void): void {
    this.externalPauseHook = fn;
  }

  public init(): void {
    if (this.booted || typeof window === 'undefined') return;
    this.booted = true;
    this.nativeMobileAudioMode = isMobilePwaOrTouchDevice();
    this.iosNativeAudioMode = isAppleIOSDevice();

    this.historyByStation = {
      'all-eras': loadStationRotationHistory('all-eras'),
      '70s-80s': loadStationRotationHistory('70s-80s'),
      '90s-2000s': loadStationRotationHistory('90s-2000s'),
    };
    this.loadListenerPrefs();
    this.activeStationId = this.listenerPrefs.stationId || 'all-eras';
    this.createAudioElements();
    this.bindBackgroundContinuityGuards();
    this.refreshEligibleCatalog();

    this.catalogUnsub = MusicCatalogService.subscribe(() => {
      this.refreshEligibleCatalog();
    });

    void this.fetchServerConfig().then(() => {
      this.refreshEligibleCatalog();
      void this.refreshLiveFeeds();
    });

    void this.hydrateHealthFromServer();
  }

  /**
   * Guarantees uninterrupted continuous audio when switching apps, tabs, or turning off
   * the screen on iPhone / iPad (iOS Safari & Home Screen PWA) and Android PWAs.
   */
  private bindBackgroundContinuityGuards(): void {
    if (this.visibilityBound || typeof document === 'undefined' || typeof window === 'undefined') return;
    this.visibilityBound = true;

    const keepBroadcastAlive = () => {
      if (!this.listenerPowerOn || this.phase === 'paused' || this.phase === 'off' || this.phase === 'offline') {
        return;
      }

      if (this.audioCtx && this.audioCtx.state !== 'running') {
        void this.audioCtx.resume().catch(() => { });
      }

      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch { }
      }

      // Resume Chancellor voice (or mobile silent keepalive during TTS fetch) if speaking mid-commercial or welcome
      if (this.chancellorSpeaking) {
        keepChancellorVoiceAliveInBackground();
      }
      const activeMobileAudio = this.decks?.[this.activeDeckId]?.audio;
      if (
        this.voiceUsingActiveDeck &&
        activeMobileAudio &&
        !isChancellorVoiceUserPaused() &&
        activeMobileAudio.paused &&
        !activeMobileAudio.ended &&
        activeMobileAudio.src &&
        activeMobileAudio.src !== SILENT_WAV_DATA_URI
      ) {
        void activeMobileAudio.play().catch(() => { });
      }

      // Resume active music deck (and incoming deck if mid-15s crossfade!)
      if (!this.voiceUsingActiveDeck && this.decks && (this.phase === 'playing' || this.phase === 'crossfading')) {
        const active = this.decks[this.activeDeckId];
        if (active.track && active.audio.src && !active.audio.ended && active.audio.paused) {
          void active.audio.play().catch(() => { });
        }
        if (this.activeCrossfade) {
          const incoming = this.decks[this.activeCrossfade.inDeckId];
          if (incoming.track && incoming.audio.src && !incoming.audio.ended && incoming.audio.paused) {
            void incoming.audio.play().catch(() => { });
          }
          this.advanceActiveCrossfade();
        }
      }

      // Secondary mobile iOS/Android screen-lock tick retry (350ms)
      if (this.bgResumeTimer) clearTimeout(this.bgResumeTimer);
      this.bgResumeTimer = setTimeout(() => {
        if (!this.listenerPowerOn || this.phase === 'paused' || !this.decks) return;
        if (this.chancellorSpeaking) keepChancellorVoiceAliveInBackground();
        if (!this.voiceUsingActiveDeck && (this.phase === 'playing' || this.phase === 'crossfading')) {
          const active = this.decks[this.activeDeckId];
          if (active.track && active.audio.src && !active.audio.ended && active.audio.paused) {
            void active.audio.play().catch(() => { });
          }
        }
      }, 350);
    };

    document.addEventListener('visibilitychange', keepBroadcastAlive);
    window.addEventListener('pageshow', keepBroadcastAlive);
    window.addEventListener('pagehide', keepBroadcastAlive);
    window.addEventListener('focus', keepBroadcastAlive);
  }

  private getActiveHistory(): RadioRotationHistory {
    return this.historyByStation[this.activeStationId] || this.historyByStation['all-eras'];
  }

  private saveActiveHistory(): void {
    saveStationRotationHistory(this.activeStationId, this.getActiveHistory());
  }

  private loadListenerPrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(LISTENER_PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const validStation =
          parsed?.stationId === '70s-80s' ||
            parsed?.stationId === '90s-2000s' ||
            parsed?.stationId === 'all-eras'
            ? (parsed.stationId as RadioStationId)
            : 'all-eras';
        this.listenerPrefs = {
          location: typeof parsed?.location === 'string' ? parsed.location : '',
          weatherEnabled: parsed?.weatherEnabled !== false,
          entertainmentEnabled: parsed?.entertainmentEnabled !== false,
          stationId: validStation,
        };
      }
    } catch { }
  }

  private saveListenerPrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(LISTENER_PREFS_KEY, JSON.stringify(this.listenerPrefs));
    } catch { }
  }

  private async hydrateHealthFromServer(): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const res = await fetch('/api/ai-radio/health', { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (!body?.ok || !body.health) return;
      const now = Date.now();
      const tracksObj = body.health.tracks || {};
      this.adminDisabledTrackIds.clear();
      for (const [id, rec] of Object.entries<any>(tracksObj)) {
        if (rec?.manuallyDisabled) {
          this.adminDisabledTrackIds.add(id);
        }
        if (typeof rec?.suppressedUntil === 'number' && rec.suppressedUntil > now) {
          this.suppressedTracks.set(id, {
            until: rec.suppressedUntil,
            failureCount: Number(rec.failureCount) || 1,
          });
        }
      }
      if (Array.isArray(body.health.recoveryEvents)) {
        this.recentRecoveryEvents = body.health.recoveryEvents.slice(0, 20);
      }
      this.refreshEligibleCatalog();
    } catch { }
  }

  private getActiveSuppressedSet(): Set<string> {
    const now = Date.now();
    const blocked = new Set<string>(this.adminDisabledTrackIds);
    for (const [id, entry] of this.suppressedTracks.entries()) {
      if (entry.until > now) {
        blocked.add(id);
      } else {
        this.suppressedTracks.delete(id);
      }
    }
    for (const [url, until] of this.suppressedAudioUrls.entries()) {
      if (until <= now) {
        this.suppressedAudioUrls.delete(url);
      }
    }
    if (this.suppressedAudioUrls.size > 0) {
      for (const track of this.allEligiblePool) {
        if (this.suppressedAudioUrls.has(track.audioUrl)) {
          blocked.add(track.id);
        }
      }
    }
    return blocked;
  }

  public restoreTrackInEngine(trackId: string): void {
    this.suppressedTracks.delete(trackId);
    this.adminDisabledTrackIds.delete(trackId);
    this.currentTrackRetries.delete(trackId);
    const matching = this.allEligiblePool.find((t) => t.id === trackId);
    if (matching) {
      this.suppressedAudioUrls.delete(matching.audioUrl);
    }
    this.refreshEligibleCatalog();
  }

  public disableTrackInEngine(trackId: string): void {
    this.adminDisabledTrackIds.add(trackId);
    this.upNext = this.upNext.filter((t) => t.id !== trackId);
    this.refreshEligibleCatalog();
  }

  public getConfig(): AiRadioConfig {
    return this.config;
  }

  public getListenerPrefs(): ListenerRadioPrefs {
    return { ...this.listenerPrefs };
  }

  public getEligiblePool(): EligibleRadioTrack[] {
    return this.eligiblePool;
  }

  public getAllEligiblePool(): EligibleRadioTrack[] {
    return this.allEligiblePool;
  }

  private syncTtsConfigMetrics(): void {
    this.ttsMetrics = {
      ...this.ttsMetrics,
      activeVoice: this.config.chancellorVoice,
      voiceSpeed: this.config.chancellorVoiceSpeed,
      serviceStatus: !this.config.ttsEnabled
        ? 'disabled'
        : this.ttsMetrics.serviceStatus === 'disabled'
          ? 'ready'
          : this.ttsMetrics.serviceStatus,
      welcomeStatus: !this.config.welcomeEnabled
        ? 'disabled'
        : this.config.welcomeApproved
          ? 'approved'
          : 'draft',
      djStatus: !this.config.ttsEnabled
        ? 'disabled'
        : this.chancellorSpeaking
          ? 'speaking'
          : 'idle',
    };
  }

  public async fetchServerConfig(): Promise<AiRadioConfig> {
    if (typeof window === 'undefined') return this.config;
    try {
      const res = await fetch('/api/ai-radio/config', { cache: 'no-store' });
      if (res.ok) {
        const body = await res.json().catch(() => null);
        if (body?.ok && body.config) {
          this.applyConfig(body.config);
        }
      }
    } catch { }
    return this.config;
  }

  public applyConfig(next: AiRadioConfig): void {
    const wasEnabled = this.config.stationEnabled;
    this.config = next;
    this.syncTtsConfigMetrics();

    if (!next.stationEnabled) {
      if (wasEnabled || this.listenerPowerOn || this.phase !== 'offline') {
        this.sessionToken++;
        this.stopTickLoop();
        this.stopAllAudioElements();
        this.listenerPowerOn = false;
        this.chancellorSpeaking = false;
        this.activeCommercialTitle = null;
        this.crossfadeInProgress = false;
        this.activeCrossfade = null;
        this.trackCompletionLocked = false;
        this.phase = 'offline';
        this.errorMessage = next.stationOfflineMessage || OFFICIAL_RADIO_IDENTITY.defaultOfflineMessage;
      }
    } else if (this.phase === 'offline') {
      this.phase = 'off';
      this.errorMessage = null;
    }

    this.refreshEligibleCatalog();
    this.emit();
  }

  private clearPreparedBuffers(): void {
    if (this.preparedBreak?.predecodedBlobUrl) {
      try {
        URL.revokeObjectURL(this.preparedBreak.predecodedBlobUrl);
      } catch { }
    }
    if (this.preparedGuestGateAudio?.predecodedBlobUrl) {
      try {
        URL.revokeObjectURL(this.preparedGuestGateAudio.predecodedBlobUrl);
      } catch { }
    }
    if (this.preparedSongIntro?.predecodedBlobUrl) {
      try {
        URL.revokeObjectURL(this.preparedSongIntro.predecodedBlobUrl);
      } catch { }
    }
    this.preparedBreak = null;
    this.prepareBreakInFlightForId = null;
    this.prepareBreakPromise = null;
    this.preparedSongIntro = null;
    this.prepareSongIntroForId = null;
    this.prepareSongIntroPromise = null;
    this.preparedGuestGateAudio = null;
    this.prepareGuestGatePromise = null;
    this.preloadedNext = null;
    this.preloadNextInFlightForId = null;
  }

  /**
   * Synchronizes the listener's authentication state from AuthContext.
   * - Authenticated members/admins receive unlimited 24/7 radio playback.
   * - Unauthenticated visitors (e.g. arriving from a shared radio link) receive 3 free songs,
   *   followed immediately by DJ Chancellor's spoken invitation to create a free ChanceTEK One account.
   */
  public setListenerAuthenticated(isAuthenticated: boolean): void {
    const prev = this.listenerAuthenticated;
    this.listenerAuthenticated = isAuthenticated;
    if (isAuthenticated) {
      clearGuestSharedSession();
      if (this.phase === 'guest-gate') {
        this.phase = this.config.stationEnabled ? 'off' : 'offline';
        this.statusNotice = null;
        this.errorMessage = null;
      }
    }
    if (prev !== isAuthenticated) {
      this.emit();
    }
  }

  private isGuestPreviewEnforced(): boolean {
    return !this.listenerAuthenticated;
  }

  private shouldTriggerGuestSignupGateAfterCurrentSong(): boolean {
    if (!this.isGuestPreviewEnforced()) return false;
    const state = getSharedRadioPreviewState();
    return state.songsCompleted + 1 >= MAX_GUEST_RADIO_SONGS;
  }

  private getUnlockedVoiceFallbackAudio(): HTMLAudioElement | null {
    if (!this.decks || !this.nativeMobileAudioMode) return null;
    // On mobile (iOS/Android), always use whichever deck (A or B) currently owns the active OS media session.
    return this.decks[this.activeDeckId]?.audio || this.decks.A.audio || null;
  }

  /**
   * Executes a DJ Chancellor announcement cleanly on the CURRENTLY ACTIVE deck (`Deck A` or `Deck B`)
   * on mobile devices so background playback NEVER pauses or drops when the user is on a different
   * screen, another app, or lock screen — even after 15-second A <-> B crossfades!
   * On desktop, returns `null` so desktop uses its dedicated Web Audio mastering voice bus.
   */
  private async withMobileVoiceDeck<T>(
    fn: (primaryAudioEl: HTMLAudioElement | null) => Promise<T>
  ): Promise<T> {
    if (!this.nativeMobileAudioMode || !this.decks) {
      return fn(null);
    }
    const el = this.decks[this.activeDeckId].audio;
    el.onended = null;
    el.onerror = null;
    this.voiceUsingActiveDeck = true;
    try {
      return await fn(el);
    } finally {
      this.voiceUsingActiveDeck = false;
    }
  }

  public selectStation(stationId: RadioStationId): void {
    const stationDef = getRadioStationDefinition(stationId);
    if (this.activeStationId === stationDef.id) return;

    this.activeStationId = stationDef.id;
    this.listenerPrefs = { ...this.listenerPrefs, stationId: stationDef.id };
    this.saveListenerPrefs();

    // Clear previous station's queue & preloads so old-station tracks NEVER enter the new queue
    this.upNext = [];
    this.clearPreparedBuffers();
    this.errorMessage = null;
    this.refreshEligibleCatalog();

    this.appendLog(
      'station',
      `Switched to ${stationDef.name}`,
      `${stationDef.decadeLabel} · ${this.eligiblePool.length} verified eligible tracks`
    );

    if (this.eligiblePool.length === 0) {
      this.pendingStationNotice =
        stationDef.requiresVerifiedYear
          ? `No verified ${stationDef.decadeLabel} Neo Soul / R&B tracks are currently available in the catalog. Add verified release years to enable this station.`
          : 'No eligible Neo Soul / R&B tracks found in the catalog.';
    } else if (this.listenerPowerOn && (this.phase === 'playing' || this.phase === 'crossfading')) {
      this.pendingStationNotice = `Switched to ${stationDef.name}. Next mix blend will transition smoothly into this channel.`;
    } else {
      this.pendingStationNotice = null;
    }

    this.emit();
  }

  public updateListenerPrefs(partial: Partial<ListenerRadioPrefs>): void {
    const locationChanged =
      partial.location !== undefined && partial.location.trim() !== this.listenerPrefs.location.trim();
    this.listenerPrefs = {
      ...this.listenerPrefs,
      ...partial,
      location:
        partial.location !== undefined ? partial.location.trim().slice(0, 100) : this.listenerPrefs.location,
    };
    this.saveListenerPrefs();
    if (partial.stationId && partial.stationId !== this.activeStationId) {
      this.selectStation(partial.stationId);
      return;
    }
    if (locationChanged || partial.weatherEnabled || partial.entertainmentEnabled) {
      void this.refreshLiveFeeds();
    }
    this.emit();
  }

  public async refreshLiveFeeds(): Promise<void> {
    if (typeof window === 'undefined') return;
    const effectiveLocation =
      this.listenerPrefs.location.trim() || this.config.defaultWeatherLocation || 'Atlanta, GA';

    const jobs: Promise<void>[] = [];

    if (this.config.weatherEnabled && this.listenerPrefs.weatherEnabled) {
      jobs.push(
        fetch(`/api/ai-radio/weather?location=${encodeURIComponent(effectiveLocation)}`, {
          cache: 'no-store',
        })
          .then((r) => r.json())
          .then((body) => {
            if (body?.ok && body.available && body.weather) {
              this.weatherReport = body.weather;
            } else {
              this.weatherReport = null;
            }
          })
          .catch(() => {
            this.weatherReport = null;
          })
      );
    } else {
      this.weatherReport = null;
    }

    if (this.config.entertainmentEnabled && this.listenerPrefs.entertainmentEnabled) {
      jobs.push(
        fetch('/api/ai-radio/entertainment', { cache: 'no-store' })
          .then((r) => r.json())
          .then((body) => {
            if (body?.ok && body.available && body.entertainment) {
              this.entertainmentReport = body.entertainment;
            } else {
              this.entertainmentReport = null;
            }
          })
          .catch(() => {
            this.entertainmentReport = null;
          })
      );
    } else {
      this.entertainmentReport = null;
    }

    jobs.push(this.refreshDailyBriefingFeed());

    await Promise.all(jobs);
    this.emit();
  }

  private async refreshDailyBriefingFeed(): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const res = await fetch('/api/ai-radio/daily-briefing', { cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (body?.ok && body.available && body.briefing) {
        this.dailyBriefingReport = body.briefing;
        this.dailyBriefingFetchedAtMs = Date.now();
      }
    } catch {
      // Keep last valid snapshot if transient network glitch; never fabricate
    }
  }

  private pickDailyBriefingForBreak(
    breakNumber: number,
    advanceHeadlineCursor: boolean
  ): CommercialDailyBriefingPayload | null {
    if (!shouldIncludeDailyBriefingInBreak(breakNumber)) return null;
    const report = this.dailyBriefingReport;
    if (!report?.available) return null;

    let nationalHeadline = null;
    if (report.nationalNews.length > 0) {
      const nextIdx = (this.lastNationalNewsIdx + 1) % report.nationalNews.length;
      if (advanceHeadlineCursor) {
        this.lastNationalNewsIdx = nextIdx;
      }
      nationalHeadline = report.nationalNews[nextIdx];
    }

    const stocks = report.stocks.slice(0, 3);
    const crypto = report.crypto.slice(0, 2);
    if (stocks.length === 0 && crypto.length === 0 && !nationalHeadline) {
      return null;
    }

    return {
      stocks,
      crypto,
      nationalHeadline,
    };
  }

  public refreshEligibleCatalog(): void {
    const allTracks = MusicCatalogService.getAllTracks();
    const allAlbums = MusicCatalogService.getAllAlbums();
    const albumYearMap = buildAlbumYearMap(allAlbums);
    const blockedIds = this.getActiveSuppressedSet();

    this.allEligiblePool = discoverEligibleNeoSoulRnbTracks(
      allTracks,
      this.config,
      (t) => MusicCatalogService.resolveTrackCover(t),
      albumYearMap
    );
    this.stationPoolCounts = computeStationPoolCounts(this.allEligiblePool, blockedIds);
    this.eligiblePool = filterTracksForStation(
      this.allEligiblePool,
      this.activeStationId,
      blockedIds
    );

    const history = this.getActiveHistory();
    const validIds = new Set(this.eligiblePool.map((t) => t.id));
    this.upNext = this.upNext.filter((t) => validIds.has(t.id));

    if (this.upNext.length < 5 && this.eligiblePool.length > 0) {
      this.upNext = buildChancellorQueue({
        pool: this.eligiblePool,
        count: 6,
        currentTrack: this.currentTrack && validIds.has(this.currentTrack.id) ? this.currentTrack : null,
        recentTrackIds: history.recentTrackIds,
        recentArtists: history.recentArtists,
        existingQueue: this.upNext,
        stationId: this.activeStationId,
      });
    }

    if (!this.listenerPowerOn && !this.chancellorSpeaking && this.upNext[0]) {
      this.chancellorScript = formatLiveWelcomeScript({
        template: this.config.welcomeScript,
        upcomingTrack: this.upNext[0],
        station: getRadioStationDefinition(this.activeStationId),
      });
    }

    this.emit();
  }

  private createAudioElements(): void {
    if (typeof window === 'undefined' || this.decks) return;

    const ensureDomHost = (): HTMLElement | null => {
      if (typeof document === 'undefined' || !document.body) return null;
      let host = document.getElementById('chancetek-ai-radio-audio-host');
      if (!host) {
        host = document.createElement('div');
        host.id = 'chancetek-ai-radio-audio-host';
        host.setAttribute('aria-hidden', 'true');
        host.style.cssText =
          'position:fixed;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;z-index:-1;';
        document.body.appendChild(host);
      }
      return host;
    };

    const makeDeck = (id: 'A' | 'B'): MusicDeck => {
      const audio = document.createElement('audio');
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      (audio as any).playsInline = true;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      audio.setAttribute('x-webkit-airplay', 'allow');
      ensureDomHost()?.appendChild(audio);

      // Native audio `timeupdate` drives 15s mix blends & commercial pre-fetch even when screen is off!
      audio.addEventListener('timeupdate', () => {
        if (!this.listenerPowerOn || this.voiceUsingActiveDeck) return;
        if (id === this.activeDeckId) {
          this.onBroadcastTick();
        } else if (this.activeCrossfade && this.activeCrossfade.inDeckId === id) {
          this.advanceActiveCrossfade();
        }
      });

      // Mobile PWA screen-lock / app-switch pause recovery guard (covers BOTH music & Deck A voice announcements!)
      audio.addEventListener('pause', () => {
        if (
          id !== this.activeDeckId ||
          !this.listenerPowerOn ||
          this.phase === 'paused' ||
          this.phase === 'off' ||
          this.phase === 'offline' ||
          audio.ended ||
          !audio.src ||
          audio.src === SILENT_WAV_DATA_URI ||
          typeof document === 'undefined' ||
          !document.hidden
        ) {
          return;
        }
        if (this.voiceUsingActiveDeck) {
          if (isChancellorVoiceActive() && !isChancellorVoiceUserPaused()) {
            void audio.play().catch(() => { });
          }
          return;
        }
        if (
          this.phase !== 'welcome' &&
          this.phase !== 'commercial-break' &&
          this.phase !== 'dj-intro' &&
          this.phase !== 'guest-gate' &&
          !this.crossfadeInProgress
        ) {
          if (this.audioCtx && this.audioCtx.state !== 'running') {
            void this.audioCtx.resume().catch(() => { });
          }
          void audio.play().catch(() => { });
        }
      });

      return {
        id,
        audio,
        sourceNode: null,
        bassEqNode: null,
        gainNode: null,
        track: null,
        loadedUrl: '',
        gainValue: id === 'A' ? 1 : 0,
        autoplayUnlocked: false,
      };
    };

    this.decks = {
      A: makeDeck('A'),
      B: makeDeck('B'),
    };
  }

  /**
   * Synchronously unlocks BOTH Deck A and Deck B inside the user tap gesture so iOS Safari
   * and Android Chrome NEVER reject background Track 2..N transitions with NotAllowedError!
   */
  private unlockDecksInUserGesture(): void {
    if (typeof window === 'undefined' || !this.decks) return;

    // Unlock Deck B FIRST (muted silent WAV) and Deck A LAST so BOTH decks are autoplay-unlocked
    // for smooth 15-second A <-> B DJ crossfades while Deck A finishes last to claim initial playback!
    for (const id of ['B', 'A'] as const) {
      const deck = this.decks[id];
      if (deck.autoplayUnlocked) continue;
      if (!deck.audio.paused && deck.audio.src && deck.audio.src !== SILENT_WAV_DATA_URI) {
        deck.autoplayUnlocked = true;
        continue;
      }

      const prevMuted = deck.audio.muted;
      try {
        if (!deck.audio.src) {
          deck.audio.src = SILENT_WAV_DATA_URI;
        }
        deck.audio.muted = true;
        const p = deck.audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (deck.audio.src === SILENT_WAV_DATA_URI) {
              deck.audio.pause();
              try {
                deck.audio.currentTime = 0;
              } catch { }
            }
            deck.audio.muted = prevMuted;
            deck.autoplayUnlocked = true;
          }).catch(() => {
            deck.audio.muted = prevMuted;
          });
        } else {
          deck.audio.muted = prevMuted;
        }
      } catch {
        deck.audio.muted = prevMuted;
      }
    }
  }

  private ensureWebAudioGraph(): boolean {
    if (typeof window === 'undefined' || !this.decks) return false;

    // CRITICAL MOBILE PWA FIX:
    // On iOS Safari / iPhone / iPad / Android PWAs, routing <audio> through AudioContext causes
    // iOS to immediately suspend/silence playback the moment the user switches apps or locks screen.
    // Staying in native OS <audio> mode guarantees continuous background playback + smooth native crossfades!
    if (this.nativeMobileAudioMode) {
      this.webAudioActive = false;
      return false;
    }

    if (this.audioCtx && this.webAudioActive) {
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => { });
      }
      return true;
    }

    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return false;
      this.audioCtx = new AudioCtx({ latencyHint: 'interactive' });

      this.compressor = this.audioCtx.createDynamicsCompressor();
      this.compressor.threshold.value = this.config.loudnessNormalization ? -16 : -2;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = this.config.loudnessNormalization ? 4 : 12;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.14;

      // Carves a clean vocal pocket (-7.5 dB @ 2.2 kHz) in the music bed while Chancellor speaks
      this.voicePocketEq = this.audioCtx.createBiquadFilter();
      this.voicePocketEq.type = 'peaking';
      this.voicePocketEq.frequency.value = 2200;
      this.voicePocketEq.Q.value = 0.85;
      this.voicePocketEq.gain.value = 0;

      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : this.volume * this.duckMultiplier;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.8;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      this.compressor.connect(this.voicePocketEq);
      this.voicePocketEq.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);

      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        d.sourceNode = this.audioCtx.createMediaElementSource(d.audio);
        // Pro DJ Bass-Swap LowShelf EQ filter for velvet 15-second blends without low-end mud
        d.bassEqNode = this.audioCtx.createBiquadFilter();
        d.bassEqNode.type = 'lowshelf';
        d.bassEqNode.frequency.value = 210;
        d.bassEqNode.gain.value = 0;

        d.gainNode = this.audioCtx.createGain();
        d.gainNode.gain.value = id === this.activeDeckId ? 1 : 0;

        d.sourceNode.connect(d.bassEqNode);
        d.bassEqNode.connect(d.gainNode);
        d.gainNode.connect(this.compressor);
      }

      this.webAudioActive = true;
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => { });
      }
      return true;
    } catch {
      this.webAudioActive = false;
      return false;
    }
  }

  private setDeckGain(deck: MusicDeck, value: number, bassDb = 0): void {
    const clamped = Math.max(0, Math.min(1, value));
    deck.gainValue = clamped;
    if (this.webAudioActive && deck.gainNode && this.audioCtx) {
      deck.gainNode.gain.setTargetAtTime(clamped, this.audioCtx.currentTime, 0.035);
      if (deck.bassEqNode) {
        deck.bassEqNode.gain.setTargetAtTime(bassDb, this.audioCtx.currentTime, 0.08);
      }
      deck.audio.volume = 1;
    } else {
      const effectiveVol = this.isMuted ? 0 : clamped * this.volume * this.duckMultiplier;
      deck.audio.volume = Math.max(0, Math.min(1, effectiveVol));
    }
  }

  private setMusicDuck(multiplier: number): void {
    if (this.duckAnimTimer) {
      clearTimeout(this.duckAnimTimer);
      this.duckAnimTimer = null;
    }
    this.duckMultiplier = Math.max(0.04, Math.min(1, multiplier));
    if (this.webAudioActive && this.voicePocketEq && this.audioCtx) {
      const pocketDb = this.duckMultiplier < 0.5 ? -10 : 0;
      const eqTau = this.duckMultiplier < 0.5 ? 0.08 : 0.25;
      this.voicePocketEq.gain.setTargetAtTime(pocketDb, this.audioCtx.currentTime, eqTau);
    }
    this.syncOutputVolume();
  }

  /**
   * Smoothly lowers the playing song underneath DJ Chancellor's announcement (down-ramp ~240ms)
   * and smoothly swells the music right back up to 100% (~1000ms) once the announcement finishes!
   */
  private animateMusicDuckTo(target: number, durationMs = 950): void {
    const clampedTarget = Math.max(0.04, Math.min(1, target));
    if (this.duckAnimTimer) {
      clearTimeout(this.duckAnimTimer);
      this.duckAnimTimer = null;
    }

    if (this.webAudioActive && this.masterGain && this.audioCtx) {
      this.duckMultiplier = clampedTarget;
      const effective = this.isMuted ? 0 : this.volume * clampedTarget;
      const tau = Math.max(0.04, durationMs / 3500);
      this.masterGain.gain.setTargetAtTime(effective, this.audioCtx.currentTime, tau);
      if (this.voicePocketEq) {
        this.voicePocketEq.gain.setTargetAtTime(clampedTarget < 0.5 ? -10 : 0, this.audioCtx.currentTime, tau);
      }
      setChancellorVoiceVolume(this.volume, this.isMuted);
      return;
    }

    // Native mobile/Android smooth wall-clock volume fader
    const startVal = this.duckMultiplier;
    const startMs = Date.now();
    const totalMs = Math.max(80, durationMs);
    const step = () => {
      const p = Math.min(1, (Date.now() - startMs) / totalMs);
      const s = p * p * (3 - 2 * p);
      this.duckMultiplier = startVal + (clampedTarget - startVal) * s;
      this.syncOutputVolume();
      if (p < 1) {
        this.duckAnimTimer = setTimeout(step, 40);
      } else {
        this.duckAnimTimer = null;
      }
    };
    step();
  }

  private async resolvePlayableTrackUrl(track: EligibleRadioTrack): Promise<string> {
    const rawUrl = (track.audioUrl || '').trim();
    if (rawUrl.startsWith('indexeddb://')) {
      const key = rawUrl.replace('indexeddb://', '').split('?')[0];
      const resolvedByKey = key ? await AudioStorageService.getAudioUrl(key) : null;
      if (resolvedByKey) return resolvedByKey;
      const resolvedById = await AudioStorageService.getAudioUrl(track.id);
      if (resolvedById) return resolvedById;
    }
    const authentic = getAuthenticAudioUrl({
      id: track.id,
      title: track.title,
      artistName: track.artistName,
      audioUrl: rawUrl,
    });
    const candidate = authentic || rawUrl;
    return toCorsSafeDJAudioUrl(candidate);
  }

  private appendLog(type: BroadcastLogEntry['type'], title: string, detail: string): void {
    const entry: BroadcastLogEntry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type,
      title,
      detail,
      stationId: this.activeStationId,
      timestamp: new Date().toISOString(),
    };
    this.broadcastLog = [entry, ...this.broadcastLog].slice(0, 40);
  }

  private recordTrackHistory(track: EligibleRadioTrack): void {
    const history = this.getActiveHistory();
    history.recentTrackIds = [
      track.id,
      ...history.recentTrackIds.filter((id) => id !== track.id),
    ].slice(0, 40);
    history.recentArtists = [track.artistName, ...history.recentArtists].slice(0, 20);
    this.saveActiveHistory();
    this.recentlyPlayed = [track, ...this.recentlyPlayed.filter((t) => t.id !== track.id)].slice(0, 20);
  }

  private popNextTrack(excludeTrackId?: string): EligibleRadioTrack | null {
    const blockedIds = this.getActiveSuppressedSet();
    if (excludeTrackId) blockedIds.add(excludeTrackId);

    const activePool = filterTracksForStation(this.allEligiblePool, this.activeStationId, blockedIds);
    if (activePool.length === 0) return null;

    const validIds = new Set(activePool.map((t) => t.id));
    this.upNext = this.upNext.filter((t) => validIds.has(t.id));

    const history = this.getActiveHistory();
    if (this.upNext.length < 4) {
      this.upNext = buildChancellorQueue({
        pool: activePool,
        count: 6,
        currentTrack: this.currentTrack && validIds.has(this.currentTrack.id) ? this.currentTrack : null,
        recentTrackIds: history.recentTrackIds,
        recentArtists: history.recentArtists,
        existingQueue: this.upNext,
        stationId: this.activeStationId,
      });
    }

    const next = this.upNext.shift() || activePool[0] || null;
    if (this.upNext.length < 4) {
      this.upNext = buildChancellorQueue({
        pool: activePool,
        count: 6,
        currentTrack: next || this.currentTrack,
        recentTrackIds: history.recentTrackIds,
        recentArtists: history.recentArtists,
        existingQueue: this.upNext,
        stationId: this.activeStationId,
      });
    }
    return next;
  }

  private postHealthTelemetry(payload: Record<string, any>): void {
    if (typeof window === 'undefined') return;
    fetch('/api/ai-radio/health', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => { });
  }

  // ── Public Listener Power Controls (ON / OFF) & Broadcast Transport ────────

  public async turnOn(): Promise<void> {
    // Synchronously initialize & unlock audio inside the user tap gesture BEFORE any awaits!
    this.init();
    if (this.nativeMobileAudioMode) {
      try {
        const navAny = navigator as any;
        if (navAny?.audioSession && navAny.audioSession.type !== 'playback') {
          navAny.audioSession.type = 'playback';
        }
      } catch { }
      // On Android / non-iOS mobile, also unlock shared voice audio BEFORE Deck B & Deck A so
      // foreground DJ mix drops over ducked intros work smoothly while Deck A stays primary!
      if (!this.iosNativeAudioMode) {
        unlockChancellorAudioInGesture();
      }
      this.unlockDecksInUserGesture();
    } else {
      unlockChancellorAudioInGesture();
      this.unlockDecksInUserGesture();
    }
    this.errorMessage = null;
    this.statusNotice = null;
    this.pendingStationNotice = null;

    if (!this.config.stationEnabled) {
      this.listenerPowerOn = false;
      this.phase = 'offline';
      this.errorMessage =
        this.config.stationOfflineMessage || OFFICIAL_RADIO_IDENTITY.defaultOfflineMessage;
      this.emit();
      return;
    }

    const stationDef = getRadioStationDefinition(this.activeStationId);
    if (this.config.disabledStationIds?.includes(this.activeStationId)) {
      this.listenerPowerOn = false;
      this.phase = 'offline';
      this.errorMessage = `${stationDef.name} is temporarily paused by station administration. Try selecting another station.`;
      this.emit();
      return;
    }

    // Shared AI Radio 3-Song Guest Preview Gate: if an unauthenticated visitor has already
    // enjoyed their 3 free songs, have DJ Chancellor announce account creation instead of Song 4.
    if (this.isGuestPreviewEnforced() && getSharedRadioPreviewState().limitReached) {
      const gateToken = ++this.sessionToken;
      this.externalPauseHook?.();
      this.ensureWebAudioGraph();
      this.stopTickLoop();
      this.stopAllAudioElements();
      await this.runGuestSignupGate(gateToken, false);
      return;
    }

    this.externalPauseHook?.();
    this.ensureWebAudioGraph();

    const token = ++this.sessionToken;
    this.stopAllAudioElements();
    this.clearPreparedBuffers();
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.crossfadeSkippedForTrackId = null;
    this.activeCrossfade = null;
    this.recoveryInProgress = false;
    this.consecutiveErrors = 0;
    this.completedSongsSinceBreak = 0;
    this.duckMultiplier = 1;
    this.currentTrackRetries.clear();
    this.lastAnnouncedTrackId = null;

    this.upNext = [];
    this.refreshEligibleCatalog();

    if (this.eligiblePool.length === 0) {
      this.listenerPowerOn = false;
      this.phase = 'error';
      this.errorMessage = stationDef.requiresVerifiedYear
        ? `No eligible ${stationDef.decadeLabel} Neo Soul or R&B tracks with verified release years are currently available for ${stationDef.name}. Switch to All Eras or verify track release years in Admin.`
        : 'No eligible Neo Soul or R&B tracks found in the ChanceTEK One catalog yet.';
      this.emit();
      return;
    }

    this.listenerPowerOn = true;
    void this.refreshLiveFeeds();

    const openingTrack = this.popNextTrack();
    if (!openingTrack) {
      this.turnOff();
      return;
    }

    this.currentTrack = openingTrack;
    const formattedWelcome = formatLiveWelcomeScript({
      template: this.config.welcomeScript,
      upcomingTrack: openingTrack,
      station: stationDef,
    });
    this.chancellorScript = formattedWelcome;
    this.appendLog(
      'welcome',
      `${stationDef.name} — ON AIR`,
      `Hosted by Chancellor · Opening with "${openingTrack.title}" by ${openingTrack.artistName}`
    );

    // Silently pre-buffer Song 1's URL in the background WITHOUT starting playback yet!
    let resolvedOpeningUrl = '';
    const preloadedOpeningUrlPromise = this.resolvePlayableTrackUrl(openingTrack).then((url) => {
      if (url) resolvedOpeningUrl = url;
      if (this.decks && this.sessionToken === token && url && !this.nativeMobileAudioMode) {
        const d = this.decks[this.activeDeckId];
        d.track = openingTrack;
        d.loadedUrl = url;
        d.audio.src = url;
        d.audio.load();
      }
      return url;
    });

    if (this.config.welcomeEnabled && this.config.ttsEnabled) {
      // STRICT DIRECTIVE: NO music plays at all during the very first opening station welcome!
      // On mobile, engage silent PCM keepalive on Deck A immediately inside the tap gesture so even
      // if the user switches apps while OpenAI synthesizes the welcome, the OS never freezes the tab!
      if (this.decks) {
        this.activeDeckId = 'A';
        if (this.nativeMobileAudioMode) {
          this.engageMobileDeckKeepalive(token);
        } else {
          try {
            this.decks.A.audio.pause();
            this.decks.B.audio.pause();
          } catch {}
        }
      }
      this.setMusicDuck(1);
      this.phase = 'welcome';
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = `Chancellor — Station Welcome (${stationDef.shortName})`;
      this.lastAnnouncedTrackId = openingTrack.id;
      this.updateAnnouncementMediaSession(this.chancellorSegmentLabel);
      this.emit();

      let openingHandedOff = false;
      await this.speakChancellorSegment(
        token,
        {
          segmentType: 'station-welcome',
          stationId: this.activeStationId,
          upcomingTrack: {
            title: openingTrack.title,
            artistName: openingTrack.artistName,
            albumTitle: openingTrack.albumTitle,
            genre: openingTrack.subgenre,
          },
        },
        {
          nearEndLeadSec: 0,
          onEndedSync: this.nativeMobileAudioMode
            ? () => {
                if (resolvedOpeningUrl) {
                  openingHandedOff = this.startTrackSynchronouslyOnMobileDeck(
                    openingTrack,
                    resolvedOpeningUrl,
                    token
                  );
                  return openingHandedOff;
                }
                return false;
              }
            : undefined,
        }
      );

      if (openingHandedOff || this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) {
        return;
      }

      this.chancellorSpeaking = false;
      this.setMusicDuck(1);
      const openingUrl = resolvedOpeningUrl || (await preloadedOpeningUrlPromise);
      if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
      if (this.nativeMobileAudioMode && openingUrl) {
        this.startTrackSynchronouslyOnMobileDeck(openingTrack, openingUrl, token);
        return;
      }
      await this.playTrackOnActiveDeck(openingTrack, token, false, openingUrl, false);
      return;
    }

    if (this.nativeMobileAudioMode && !resolvedOpeningUrl) {
      this.engageMobileDeckKeepalive(token);
    }
    const openingUrl = resolvedOpeningUrl || (await preloadedOpeningUrlPromise);
    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
    if (this.nativeMobileAudioMode && openingUrl) {
      this.startTrackSynchronouslyOnMobileDeck(openingTrack, openingUrl, token);
      return;
    }
    await this.playTrackOnActiveDeck(openingTrack, token, false, openingUrl);
  }

  public turnOff(): void {
    this.sessionToken++;
    this.listenerPowerOn = false;
    this.stopTickLoop();
    if (this.bgResumeTimer) {
      clearTimeout(this.bgResumeTimer);
      this.bgResumeTimer = null;
    }
    if (this.duckAnimTimer) {
      clearTimeout(this.duckAnimTimer);
      this.duckAnimTimer = null;
    }
    this.clearPreparedBuffers();
    this.stopAllAudioElements(true);
    this.phase = this.config.stationEnabled ? 'off' : 'offline';
    this.chancellorSpeaking = false;
    this.chancellorSegmentLabel = 'OFF AIR';
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.activeCrossfade = null;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
    this.duckMultiplier = 1;
    this.pendingStationNotice = null;
    this.statusNotice = null;
    this.syncTtsConfigMetrics();
    if (typeof window !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch { }
    }
    this.emit();
  }

  public togglePower(): void {
    if (this.listenerPowerOn && this.phase !== 'off' && this.phase !== 'offline' && this.phase !== 'standby') {
      this.turnOff();
    } else {
      void this.turnOn();
    }
  }

  public async tuneIn(): Promise<void> {
    await this.turnOn();
  }

  public stop(): void {
    this.turnOff();
  }

  public togglePause(): void {
    if (!this.listenerPowerOn || this.phase === 'off' || this.phase === 'standby' || this.phase === 'error') {
      void this.turnOn();
      return;
    }
    if (!this.config.stationEnabled || this.phase === 'offline') {
      return;
    }

    const activeDeck = this.decks?.[this.activeDeckId];
    if (this.phase === 'paused') {
      if (this.audioCtx?.state === 'suspended') {
        void this.audioCtx.resume().catch(() => { });
      }
      if (this.chancellorSpeaking) {
        this.phase = this.activeCommercialTitle ? 'commercial-break' : 'dj-intro';
        resumeChancellorVoice();
      }
      if (activeDeck && activeDeck.track && !this.voiceUsingActiveDeck && this.phase !== 'commercial-break') {
        this.phase = this.activeCrossfade ? 'crossfading' : 'playing';
        this.lastProgressChangeMs = Date.now();
        void activeDeck.audio.play().catch(() => { });
        if (this.activeCrossfade && this.decks) {
          void this.decks[this.activeCrossfade.inDeckId].audio.play().catch(() => { });
        }
        this.startTickLoop();
      }
      this.emit();
      return;
    }

    this.stopTickLoop();
    this.decks?.A.audio.pause();
    this.decks?.B.audio.pause();
    pauseChancellorVoice();
    this.phase = 'paused';
    this.emit();
  }

  public async skipTrack(): Promise<void> {
    if (!this.listenerPowerOn || !this.config.stationEnabled || !this.decks) return;

    // Count meaningful listens (>= 35s played) toward the 3-song guest preview so skipping at 95%
    // cannot bypass the shared radio preview limit.
    if (this.isGuestPreviewEnforced()) {
      const activeDeck = this.decks[this.activeDeckId];
      const playedSec = activeDeck?.audio?.currentTime || 0;
      if (playedSec >= 35 && this.currentTrack) {
        recordGuestRadioSongCompleted(this.currentTrack.id, this.activeStationId);
      }
      if (getSharedRadioPreviewState().limitReached) {
        const gateToken = ++this.sessionToken;
        this.stopTickLoop();
        this.clearPreparedBuffers();
        this.stopAllAudioElements();
        await this.runGuestSignupGate(gateToken, false);
        return;
      }
    }

    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.clearPreparedBuffers();
    this.stopAllAudioElements();
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.activeCrossfade = null;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
    this.duckMultiplier = 1;
    this.pendingStationNotice = null;
    this.statusNotice = null;

    const next = this.popNextTrack(this.currentTrack?.id);
    if (!next) {
      this.turnOff();
      return;
    }

    await this.playTrackOnActiveDeck(next, token, false);
  }

  public async triggerManualCommercialBreakPreview(): Promise<void> {
    if (!this.listenerPowerOn || !this.config.stationEnabled || !this.decks) return;
    unlockChancellorAudioInGesture();
    this.unlockDecksInUserGesture();
    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.crossfadeInProgress = false;
    this.activeCrossfade = null;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
    this.duckMultiplier = 1;
    await this.runCommercialBreak(token);
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.volume > 0) this.isMuted = false;
    this.syncOutputVolume();
    this.emit();
  }

  public toggleMute(): void {
    this.isMuted = !this.isMuted;
    this.syncOutputVolume();
    this.emit();
  }

  public reshuffleRotation(): void {
    const history = this.getActiveHistory();
    this.clearPreparedBuffers();
    this.upNext = buildChancellorQueue({
      pool: this.eligiblePool,
      count: 6,
      currentTrack: this.currentTrack,
      recentTrackIds: history.recentTrackIds,
      recentArtists: history.recentArtists,
      existingQueue: [],
      stationId: this.activeStationId,
    });
    this.emit();
  }

  private syncOutputVolume(): void {
    const effective = this.isMuted ? 0 : this.volume * this.duckMultiplier;
    if (this.webAudioActive && this.masterGain && this.audioCtx) {
      // Fast smooth attack when ducking for DJ Chancellor, silky gradual lift when releasing
      const tau = this.duckMultiplier < 0.5 ? 0.08 : 0.22;
      this.masterGain.gain.setTargetAtTime(effective, this.audioCtx.currentTime, tau);
    } else if (this.decks) {
      this.decks.A.audio.volume = Math.max(0, Math.min(1, this.decks.A.gainValue * effective));
      this.decks.B.audio.volume = Math.max(0, Math.min(1, this.decks.B.gainValue * effective));
    }
    setChancellorVoiceVolume(this.volume, this.isMuted);
  }

  // ── Core Broadcast Playback, Proactive Pre-Buffering & 15s DJ Blend ────────

  private attachDeckLifecycleListeners(
    deck: MusicDeck,
    track: EligibleRadioTrack,
    token: number
  ): void {
    deck.audio.onended = () => {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      // If this deck was the outgoing deck in an active 15s crossfade, finalize cleanly!
      if (this.activeCrossfade && this.activeCrossfade.outDeckId === deck.id) {
        this.finalizeActiveCrossfade();
        return;
      }

      if (deck.id !== this.activeDeckId) return;

      const cur = deck.audio.currentTime || 0;
      const dur = Number.isFinite(deck.audio.duration) ? deck.audio.duration : 0;
      const expected = track.duration || 0;

      const isPrematureFailure =
        (cur < 3 && dur <= 3) ||
        (expected >= 45 && cur < 6 && dur < 10);

      if (isPrematureFailure) {
        void this.handlePlaybackFailure(
          track,
          token,
          `Unexpected stream termination (${Math.round(cur)}s played / invalid duration).`
        );
        return;
      }

      void this.handleActiveTrackCompleted(token);
    };

    deck.audio.onerror = () => {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;
      if (deck.id !== this.activeDeckId) return;
      const mediaErr = deck.audio.error;
      const codeMap: Record<number, string> = {
        1: 'Playback aborted by browser',
        2: 'Network interruption while loading audio source',
        3: 'Audio decoding failed (corrupt or unsupported format)',
        4: 'Audio source unavailable, expired, or unsupported URL',
      };
      const reason = mediaErr ? codeMap[mediaErr.code] || `Media error code ${mediaErr.code}` : 'Audio source could not load';
      void this.handlePlaybackFailure(track, token, reason);
    };
  }

  /**
   * Keeps Deck A actively playing a silent 2-second PCM WAV loop on mobile devices
   * whenever an unavoidable async network fetch (e.g. OpenAI TTS synthesis or uncached URL)
   * must be awaited between tracks or announcements.
   * Because Deck A is NEVER paused or ended, iOS Safari & Android Chrome NEVER suspend
   * the background tab or drop the OS MediaSession while waiting for the announcement!
   */
  private engageMobileDeckKeepalive(token: number): void {
    if (
      !this.nativeMobileAudioMode ||
      !this.decks ||
      this.sessionToken !== token ||
      !this.listenerPowerOn
    ) {
      return;
    }
    const activeDeck = this.decks[this.activeDeckId];
    const el = activeDeck.audio;
    const keepaliveUrl = getMobileSilentKeepaliveBlobUrl();
    this.voiceUsingActiveDeck = true;
    el.onended = null;
    el.onerror = null;
    el.ontimeupdate = null;
    el.oncanplay = null;
    el.loop = true;
    el.muted = Boolean(this.isMuted);
    // Audibly silent PCM samples; non-zero volume ensures iOS/Android keep AVAudioSession active
    el.volume = this.isMuted ? 0 : 0.05;
    if (el.src !== keepaliveUrl || el.paused || el.ended) {
      el.src = keepaliveUrl;
      activeDeck.loadedUrl = keepaliveUrl;
      void el.play().catch(() => { });
    }
  }

  /**
   * Immediately pre-buffers the next track AND pre-synthesizes any upcoming DJ Song Intro,
   * Commercial Break, or Guest Gate Announcement at t = 0s right when a song begins on mobile.
   * Because mobile OSes aggressively throttle setInterval and timeupdate in background tabs,
   * launching the ~1.5s fetch at t = 0s (while the audio session wake event is active) gives
   * 3+ full minutes of buffer so 100% of announcements are already in RAM before `onended` fires!
   */
  private scheduleMobileProactivePreload(forTrackId: string, token: number): void {
    if (
      !this.nativeMobileAudioMode ||
      this.sessionToken !== token ||
      !this.listenerPowerOn ||
      !this.config.stationEnabled
    ) {
      return;
    }
    const guestGateWillFollow = this.shouldTriggerGuestSignupGateAfterCurrentSong();
    const breakWillFollow =
      !guestGateWillFollow &&
      shouldTriggerCommercialBreak(this.completedSongsSinceBreak + 1, this.config);

    if (guestGateWillFollow) {
      void this.prepareGuestSignupGateAnnouncement(token);
    } else if (breakWillFollow) {
      void this.prepareUpcomingCommercialBreak(forTrackId, token);
    } else {
      void this.preloadNextSongOnStandby(forTrackId, token);
    }
  }

  /**
   * Starts a pre-resolved track on Deck A with ZERO `await`s right inside an `onended` call stack.
   * Guarantees iOS Safari / iOS PWA / Android Chrome NEVER see an ended/paused Deck A between
   * Song -> Song, DJ Intro -> Song, Commercial Break -> Song, or Welcome -> Song 1!
   */
  private startTrackSynchronouslyOnMobileDeck(
    track: EligibleRadioTrack,
    playableUrl: string,
    token: number
  ): boolean {
    if (
      !this.nativeMobileAudioMode ||
      !this.decks ||
      !playableUrl ||
      this.sessionToken !== token ||
      !this.listenerPowerOn ||
      !this.config.stationEnabled
    ) {
      return false;
    }

    const deck = this.decks[this.activeDeckId];
    const other = this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];
    if (!other.audio.paused) {
      other.audio.onended = null;
      other.audio.onerror = null;
      try {
        other.audio.pause();
      } catch { }
      this.setDeckGain(other, 0, 0);
    }
    this.voiceUsingActiveDeck = false;
    this.currentTrack = track;
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.crossfadeSkippedForTrackId = null;
    this.activeCrossfade = null;
    this.recoveryInProgress = false;
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.duckMultiplier = 1;
    this.pendingStationNotice = null;
    this.statusNotice = null;
    this.phase = 'playing';
    this.errorMessage = null;
    this.lastObservedCurrentTime = -1;
    this.lastProgressChangeMs = Date.now();

    deck.track = track;
    deck.audio.onended = null;
    deck.audio.onerror = null;
    deck.audio.ontimeupdate = null;
    deck.audio.oncanplay = null;
    deck.audio.loop = false;
    deck.audio.muted = Boolean(this.isMuted);
    this.setDeckGain(deck, 1, 0);

    this.attachDeckLifecycleListeners(deck, track, token);

    deck.loadedUrl = playableUrl;
    deck.audio.src = playableUrl;

    const playPromise = deck.audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          if (this.sessionToken !== token || !this.listenerPowerOn) return;
          deck.autoplayUnlocked = true;
          this.consecutiveErrors = 0;
          this.currentTrackRetries.delete(track.id);
          this.lastProgressChangeMs = Date.now();
        })
        .catch((err: any) => {
          if (this.sessionToken !== token || !this.listenerPowerOn) return;
          const errMsg = err?.message || err?.name || 'Track failed to start playback';
          if (/abort|interrupt|notready|load/i.test(errMsg)) {
            setTimeout(() => {
              if (this.sessionToken !== token || !this.listenerPowerOn || deck.track?.id !== track.id) return;
              void deck.audio.play().catch((retryErr: any) => {
                if (this.sessionToken !== token || !this.listenerPowerOn) return;
                void this.handlePlaybackFailure(track, token, retryErr?.message || errMsg);
              });
            }, 150);
            return;
          }
          void this.handlePlaybackFailure(track, token, errMsg);
        });
    }

    this.recordTrackHistory(track);
    this.appendLog(
      'song',
      `${track.title} — ${track.artistName}`,
      `${track.subgenre}${track.releaseYear ? ` (${track.releaseYear})` : ''} · ${track.bpm} BPM`
    );
    this.updateMediaSession(track);
    this.startTickLoop();
    this.scheduleMobileProactivePreload(track.id, token);
    this.syncTtsConfigMetrics();
    this.emit();
    return true;
  }

  private async playTrackOnActiveDeck(
    track: EligibleRadioTrack,
    token: number,
    fadeIn: boolean,
    preResolvedUrl?: string,
    preserveSpeakingState = false
  ): Promise<void> {
    if (!this.decks || this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) {
      return;
    }

    const deck = this.decks[this.activeDeckId];
    const other = this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];

    if (!this.nativeMobileAudioMode || !other.audio.paused) {
      other.audio.onended = null;
      other.audio.onerror = null;
      try {
        other.audio.pause();
      } catch { }
      this.setDeckGain(other, 0, 0);
    }

    this.currentTrack = track;
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.crossfadeSkippedForTrackId = null;
    this.activeCrossfade = null;
    this.recoveryInProgress = false;
    if (!fadeIn && !preserveSpeakingState) {
      this.chancellorSpeaking = false;
      this.activeCommercialTitle = null;
    }
    this.pendingStationNotice = null;
    this.statusNotice = null;
    if (!preserveSpeakingState) {
      this.phase = 'playing';
    }
    this.errorMessage = null;
    this.lastObservedCurrentTime = -1;
    this.lastProgressChangeMs = Date.now();

    this.recordTrackHistory(track);
    this.appendLog(
      'song',
      `${track.title} — ${track.artistName}`,
      `${track.subgenre}${track.releaseYear ? ` (${track.releaseYear})` : ''} · ${track.bpm} BPM`
    );
    this.updateMediaSession(track);
    this.emit();

    try {
      const playableUrl = preResolvedUrl || (await this.resolvePlayableTrackUrl(track));
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (!playableUrl || playableUrl.trim().length === 0) {
        await this.handlePlaybackFailure(track, token, 'Empty or missing media URL.');
        return;
      }

      deck.track = track;
      this.voiceUsingActiveDeck = false;
      deck.audio.onended = null;
      deck.audio.onerror = null;
      deck.audio.ontimeupdate = null;
      deck.audio.oncanplay = null;
      deck.audio.loop = false;
      if (deck.loadedUrl !== playableUrl || deck.audio.src !== playableUrl) {
        deck.loadedUrl = playableUrl;
        deck.audio.src = playableUrl;
        if (!this.nativeMobileAudioMode) {
          deck.audio.load();
        }
      }
      this.setDeckGain(deck, fadeIn && !this.nativeMobileAudioMode ? 0.08 : 1, 0);

      this.attachDeckLifecycleListeners(deck, track, token);

      await deck.audio.play();
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      deck.autoplayUnlocked = true;
      this.consecutiveErrors = 0;
      this.currentTrackRetries.delete(track.id);
      this.lastProgressChangeMs = Date.now();

      if (fadeIn && !this.nativeMobileAudioMode) {
        this.animateFadeIn(deck, 2.2, token);
      } else {
        this.setDeckGain(deck, 1, 0);
      }

      this.startTickLoop();
      if (this.nativeMobileAudioMode) {
        this.scheduleMobileProactivePreload(track.id, token);
      }
      this.emit();
    } catch (err: any) {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;
      const reason = err?.message || 'Track failed to start playback';
      await this.handlePlaybackFailure(track, token, reason);
    }
  }

  /**
   * Wall-clock smooth fade-in (works even when screen is locked / backgrounded — never uses frozen rAF!).
   */
  private animateFadeIn(deck: MusicDeck, durationSec: number, token: number): void {
    const startMs = Date.now();
    const totalMs = Math.max(400, durationSec * 1000);
    const step = () => {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;
      const p = Math.min(1, (Date.now() - startMs) / totalMs);
      const s = p * p * (3 - 2 * p);
      this.setDeckGain(deck, Math.max(0.08, Math.sin(s * Math.PI * 0.5)), 0);
      if (p < 1) {
        setTimeout(step, 50);
      }
    };
    step();
  }

  // ── Proactive Zero-Gap Preloading (Next Track & Commercial Break) ──────────

  private async preloadNextSongOnStandby(forActiveTrackId: string, token: number): Promise<void> {
    if (!this.decks || this.preloadNextInFlightForId === forActiveTrackId) return;
    if (this.preloadedNext?.forActiveTrackId === forActiveTrackId) return;
    this.preloadNextInFlightForId = forActiveTrackId;

    try {
      const nextTrack = this.popNextTrack(forActiveTrackId);
      if (!nextTrack || this.sessionToken !== token) return;

      const playableUrl = await this.resolvePlayableTrackUrl(nextTrack);
      if (!playableUrl || this.sessionToken !== token) return;

      const standbyId: 'A' | 'B' = this.activeDeckId === 'A' ? 'B' : 'A';
      const standbyDeck = this.decks[standbyId];
      const canPreloadStandbyDeck =
        !this.crossfadeInProgress &&
        (!this.iosNativeAudioMode || typeof document === 'undefined' || !document.hidden);
      if (canPreloadStandbyDeck) {
        standbyDeck.audio.onended = null;
        standbyDeck.audio.onerror = null;
        standbyDeck.audio.loop = false;
        standbyDeck.track = nextTrack;
        standbyDeck.loadedUrl = playableUrl;
        standbyDeck.audio.src = playableUrl;
        standbyDeck.audio.load();
        this.setDeckGain(standbyDeck, 0, 0);
      }

      this.preloadedNext = {
        forActiveTrackId,
        deckId: canPreloadStandbyDeck ? standbyId : this.activeDeckId,
        track: nextTrack,
        playableUrl,
      };

      // Mobile single-element continuity: pre-synthesize & pre-decode any scheduled DJ Song Intro
      // ~35s BEFORE the current song ends so the transition at `ended` happens at 0ms latency!
      if (this.nativeMobileAudioMode && this.config.ttsEnabled) {
        const nextCompletedCount = this.completedSongsSinceBreak + 1;
        const willVoiceIntro =
          this.lastAnnouncedTrackId !== nextTrack.id &&
          (this.config.djIntroFrequency === 'every-song' ||
            (this.config.djIntroFrequency === 'selective' && nextCompletedCount === 2));

        if (willVoiceIntro && this.prepareSongIntroForId !== nextTrack.id) {
          this.prepareSongIntroForId = nextTrack.id;
          this.preparedSongIntro = null;
          const prevTrack = this.currentTrack;
          const introJob = this.fetchChancellorTtsWithRetry({
            segmentType: 'song-intro',
            stationId: this.activeStationId,
            previousTrack: prevTrack
              ? { title: prevTrack.title, artistName: prevTrack.artistName }
              : undefined,
            upcomingTrack: {
              title: nextTrack.title,
              artistName: nextTrack.artistName,
              albumTitle: nextTrack.albumTitle,
              genre: nextTrack.subgenre,
            },
          })
            .then((body) => {
              if (this.sessionToken === token && body) {
                const predecodedBlobUrl =
                  body.audioUrl && body.audioUrl.startsWith('data:audio/')
                    ? dataUriToBlobUrl(body.audioUrl)
                    : null;
                this.preparedSongIntro = { forTrackId: nextTrack.id, body, predecodedBlobUrl };
              }
              return body;
            })
            .catch(() => null);
          this.prepareSongIntroPromise = introJob;
        }
      }
    } catch {
      // Non-fatal — crossfade will still resolve dynamically if needed
    }
  }

  /**
   * Proactively synthesizes the Commercial Break + preloads Song 4 while Song 3 still has
   * ~45 seconds left, guaranteeing 0ms commercial start when Song 3 finishes (ZERO dead air!).
   */
  private prepareUpcomingCommercialBreak(forTrackId: string, token: number): Promise<void> {
    if (this.prepareBreakInFlightForId === forTrackId && this.prepareBreakPromise) {
      return this.prepareBreakPromise;
    }
    if (this.preparedBreak?.forTrackId === forTrackId) {
      return Promise.resolve();
    }
    this.prepareBreakInFlightForId = forTrackId;

    let job: Promise<void> | null = null;
    job = (async () => {
      try {
        const history = this.getActiveHistory();
        const spot = pickNextApprovedCommercial(
          this.config.commercials,
          history.recentCommercialIds
        );

        const upcomingBreakNumber = this.totalCommercialBreaks + 1;
        if (
          shouldIncludeDailyBriefingInBreak(upcomingBreakNumber) &&
          (!this.dailyBriefingReport?.available ||
            Date.now() - this.dailyBriefingFetchedAtMs > 10 * 60 * 1000)
        ) {
          await this.refreshDailyBriefingFeed();
          if (this.sessionToken !== token) return;
        }
        const dailyBriefing = this.pickDailyBriefingForBreak(upcomingBreakNumber, false);

        const includeWeather =
          !dailyBriefing &&
          this.config.weatherEnabled &&
          this.listenerPrefs.weatherEnabled &&
          Boolean(this.weatherReport?.available);

        let entertainmentItem: VerifiedEntertainmentHeadline | null = null;
        if (
          !dailyBriefing &&
          this.config.entertainmentEnabled &&
          this.listenerPrefs.entertainmentEnabled &&
          this.entertainmentReport?.available &&
          this.entertainmentReport.items.length > 0
        ) {
          const nextIdx = (this.lastEntertainmentIdx + 1) % this.entertainmentReport.items.length;
          entertainmentItem = this.entertainmentReport.items[nextIdx];
        }

        const upcomingTrack = this.popNextTrack(forTrackId);
        let upcomingPlayableUrl: string | null = null;

        // Preload Song 4 URL (and on Desktop, load onto standby deck; on Mobile keep single-element Deck A!)
        if (upcomingTrack && this.decks) {
          upcomingPlayableUrl = await this.resolvePlayableTrackUrl(upcomingTrack);
          if (this.sessionToken !== token) return;
          if (upcomingPlayableUrl && !this.crossfadeInProgress && !this.nativeMobileAudioMode) {
            const standbyId: 'A' | 'B' = this.activeDeckId === 'A' ? 'B' : 'A';
            const standbyDeck = this.decks[standbyId];
            standbyDeck.audio.onended = null;
            standbyDeck.audio.onerror = null;
            standbyDeck.track = upcomingTrack;
            standbyDeck.loadedUrl = upcomingPlayableUrl;
            standbyDeck.audio.src = upcomingPlayableUrl;
            standbyDeck.audio.load();
            this.setDeckGain(standbyDeck, 0, 0);
          }
        }

        let script = spot?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding;
        let audioUrl: string | null = spot?.audioUrl || null;
        let predecodedBlobUrl: string | null = null;
        let modelUsed: string | null = null;
        let ttsError: string | null = null;

        if (!spot?.audioUrl && this.config.ttsEnabled) {
          const body = await this.fetchChancellorTtsWithRetry({
            segmentType: 'commercial-break',
            stationId: this.activeStationId,
            commercialScript: spot?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
            weather: includeWeather ? this.weatherReport : null,
            entertainment: entertainmentItem,
            dailyBriefing: dailyBriefing || false,
            upcomingTrack: upcomingTrack
              ? {
                title: upcomingTrack.title,
                artistName: upcomingTrack.artistName,
                albumTitle: upcomingTrack.albumTitle,
                genre: upcomingTrack.subgenre,
              }
              : undefined,
          });
          if (this.sessionToken !== token) return;

          if (body?.script) script = body.script;
          if (body?.audioUrl) {
            audioUrl = body.audioUrl;
            if (body.audioUrl.startsWith('data:audio/')) {
              predecodedBlobUrl = dataUriToBlobUrl(body.audioUrl);
            }
          }
          modelUsed = body?.modelUsed || null;
          ttsError = body?.ttsError || null;
        }

        this.preparedBreak = {
          forTrackId,
          stationId: this.activeStationId,
          spot,
          upcomingTrack,
          upcomingPlayableUrl,
          script,
          audioUrl,
          predecodedBlobUrl,
          modelUsed,
          ttsError,
          includeWeather,
          weatherReport: includeWeather ? this.weatherReport : null,
          entertainmentItem,
          dailyBriefing,
        };
      } catch {
        // Fallback: runCommercialBreak will synthesize on-demand if pre-fetch failed
      } finally {
        if (job && this.prepareBreakPromise === job) {
          this.prepareBreakPromise = null;
        }
      }
    })();

    this.prepareBreakPromise = job;
    return job;
  }

  // ── Automatic Playback Failure Detection & Intelligent Recovery ────────────

  private async handlePlaybackFailure(
    failedTrack: EligibleRadioTrack,
    token: number,
    reason: string
  ): Promise<void> {
    if (this.sessionToken !== token || !this.listenerPowerOn || this.recoveryInProgress) return;
    this.recoveryInProgress = true;
    this.stopTickLoop();

    if (this.decks) {
      const activeDeck = this.decks[this.activeDeckId];
      activeDeck.audio.onended = null;
      activeDeck.audio.onerror = null;
      try {
        activeDeck.audio.pause();
        activeDeck.audio.removeAttribute('src');
        activeDeck.loadedUrl = '';
        activeDeck.audio.load();
      } catch { }
    }

    const retriesSoFar = this.currentTrackRetries.get(failedTrack.id) || 0;

    if (retriesSoFar < 1) {
      this.currentTrackRetries.set(failedTrack.id, retriesSoFar + 1);
      this.phase = 'reconnecting';
      this.statusNotice = `Reconnecting stream for "${failedTrack.title}" (retry 1/1)...`;
      this.emit();

      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      this.recoveryInProgress = false;
      await this.playTrackOnActiveDeck(failedTrack, token, false);
      return;
    }

    this.consecutiveErrors += 1;
    const prevSup = this.suppressedTracks.get(failedTrack.id);
    const totalFailures = (prevSup?.failureCount || 0) + 1;
    const suppressDurationMs = totalFailures >= 2 ? 30 * 60_000 : 10 * 60_000;
    const suppressedUntil = Date.now() + suppressDurationMs;
    this.suppressedTracks.set(failedTrack.id, { until: suppressedUntil, failureCount: totalFailures });
    if (failedTrack.audioUrl) {
      this.suppressedAudioUrls.set(failedTrack.audioUrl, suppressedUntil);
    }
    this.currentTrackRetries.delete(failedTrack.id);

    this.upNext = this.upNext.filter((t) => t.id !== failedTrack.id);
    this.refreshEligibleCatalog();

    if (this.consecutiveErrors >= 5) {
      this.recoveryInProgress = false;
      this.phase = 'error';
      this.statusNotice = null;
      this.errorMessage =
        'Multiple audio sources failed in a row. Check your connection or try another station.';
      this.postHealthTelemetry({
        kind: 'failure',
        stationId: this.activeStationId,
        track: {
          id: failedTrack.id,
          title: failedTrack.title,
          artistName: failedTrack.artistName,
          audioUrl: failedTrack.audioUrl,
        },
        reason,
        retryAttempts: retriesSoFar,
        suppressedUntil,
      });
      this.emit();
      return;
    }

    const replacement = this.popNextTrack(failedTrack.id);
    const recoveryEvent: PlaybackRecoveryEvent = {
      id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      stationId: this.activeStationId,
      failedTrackId: failedTrack.id,
      failedTrackTitle: failedTrack.title,
      failedArtistName: failedTrack.artistName,
      audioUrl: failedTrack.audioUrl,
      reason,
      retryAttempts: retriesSoFar,
      suppressed: true,
      recoveredToTrackId: replacement?.id || null,
      recoveredToTitle: replacement ? `${replacement.title} — ${replacement.artistName}` : null,
    };

    this.recentRecoveryEvents = [recoveryEvent, ...this.recentRecoveryEvents].slice(0, 25);
    this.appendLog(
      'recovery',
      `Auto-Recovered from "${failedTrack.title}"`,
      `${reason} · Temporarily suppressed & advancing to ${replacement ? `"${replacement.title}"` : 'next available track'}`
    );

    this.postHealthTelemetry({
      kind: 'failure',
      stationId: this.activeStationId,
      track: {
        id: failedTrack.id,
        title: failedTrack.title,
        artistName: failedTrack.artistName,
        audioUrl: failedTrack.audioUrl,
      },
      reason,
      retryAttempts: retriesSoFar,
      suppressedUntil,
      recoveryEvent,
    });

    if (!replacement || replacement.id === failedTrack.id) {
      this.recoveryInProgress = false;
      this.phase = 'error';
      this.statusNotice = null;
      this.errorMessage =
        'No additional playable tracks are available on this station right now. Try switching stations.';
      this.emit();
      return;
    }

    this.phase = 'reconnecting';
    this.statusNotice = `Skipping unavailable stream — advancing smoothly to "${replacement.title}"...`;
    this.emit();

    const canSpeakRecovery =
      this.config.ttsEnabled &&
      Date.now() - this.lastRecoveryTtsAt > RECOVERY_TTS_COOLDOWN_MS &&
      this.consecutiveErrors === 1;

    if (canSpeakRecovery) {
      this.lastRecoveryTtsAt = Date.now();
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = 'Chancellor — Seamless Stream Recovery';
      this.emit();
      await this.speakChancellorSegment(token, {
        segmentType: 'recovery',
        stationId: this.activeStationId,
      });
    }

    if (this.sessionToken !== token || !this.listenerPowerOn) return;
    this.recoveryInProgress = false;
    await this.playTrackOnActiveDeck(replacement, token, true);
  }

  private startTickLoop(): void {
    this.stopTickLoop();
    this.tickTimer = setInterval(() => this.onBroadcastTick(), 200);
  }

  private stopTickLoop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private onBroadcastTick(): void {
    if (
      !this.decks ||
      !this.listenerPowerOn ||
      this.voiceUsingActiveDeck ||
      (this.phase !== 'playing' && this.phase !== 'crossfading' && this.phase !== 'welcome')
    ) {
      return;
    }

    // Drive active 15-second DJ crossfade smoothly from wall-clock time (survives background throttling!)
    if (this.activeCrossfade) {
      this.advanceActiveCrossfade();
      if (typeof document === 'undefined' || !document.hidden) {
        this.emit();
      }
      return;
    }

    const deck = this.decks[this.activeDeckId];
    if (!deck.track || deck.audio.paused) return;

    const now = Date.now();
    const cur = deck.audio.currentTime || 0;

    if (Math.abs(cur - this.lastObservedCurrentTime) > 0.05) {
      this.lastObservedCurrentTime = cur;
      this.lastProgressChangeMs = now;
      if (this.statusNotice?.includes('Buffering')) {
        this.statusNotice = null;
      }
    } else {
      const stalledForMs = now - this.lastProgressChangeMs;
      if (stalledForMs >= STALL_FAILURE_MS && !this.recoveryInProgress && !this.crossfadeInProgress) {
        void this.handlePlaybackFailure(
          deck.track,
          this.sessionToken,
          `Playback stalled with no audio progress for ${Math.round(stalledForMs / 1000)}s (readyState=${deck.audio.readyState}).`
        );
        return;
      } else if (stalledForMs >= BUFFER_NOTICE_MS && !this.statusNotice) {
        this.statusNotice = 'Buffering stream — monitoring connection...';
      }
    }

    const dur =
      Number.isFinite(deck.audio.duration) && deck.audio.duration > 4
        ? deck.audio.duration
        : deck.track.duration;
    const remaining = Math.max(0, dur - cur);

    const guestGateWillFollowThisSong = this.shouldTriggerGuestSignupGateAfterCurrentSong();
    const breakWillFollowThisSong =
      !guestGateWillFollowThisSong &&
      shouldTriggerCommercialBreak(this.completedSongsSinceBreak + 1, this.config);

    const xfadeSec = Math.max(0, Math.min(25, this.config.crossfadeSeconds ?? 15));
    const preloadTrigger = Math.max(
      Math.min(PRELOAD_LEAD_SECONDS, Math.max(15, dur * 0.45)),
      xfadeSec + 12
    );

    // 1. Proactive Zero-Gap Preparation:
    // On mobile, t = 0s preload already launches on track start; cur >= 4s acts as an idempotent safety backup!
    const shouldProactivelyPreload =
      (this.nativeMobileAudioMode ? cur >= 4 || remaining <= preloadTrigger : remaining <= preloadTrigger) &&
      remaining > 2.5 &&
      !this.trackCompletionLocked &&
      !this.recoveryInProgress;

    if (shouldProactivelyPreload) {
      if (guestGateWillFollowThisSong) {
        // Unauthenticated Guest Song 3: pre-synthesize DJ Chancellor's spoken Sign-Up Invitation!
        void this.prepareGuestSignupGateAnnouncement(this.sessionToken);
      } else if (breakWillFollowThisSong) {
        // Signed-in Member Song 3: pre-synthesize the Commercial Break + pre-load Song 4 BEFORE Song 3 ends!
        void this.prepareUpcomingCommercialBreak(deck.track.id, this.sessionToken);
      } else {
        // Song 1 / Song 2: pre-load the next song onto standby deck BEFORE the 15s mix point!
        void this.preloadNextSongOnStandby(deck.track.id, this.sessionToken);
      }
    }

    const isHidden = typeof document !== 'undefined' && document.hidden;

    // 2A & 2B: On mobile, keep Song 3 -> Commercial Break / Guest Gate on the SINGLE active deck
    // via natural `onended` (ZERO-await synchronous handoff so mobile background announcements NEVER pause!).
    // On Desktop, fade the final 2.4s tail smoothly straight into the pre-buffered announcement.
    if (!this.nativeMobileAudioMode) {
      // 2A. Guest Song 3 -> ZERO-GAP Seamless Handoff into DJ Chancellor's Spoken Sign-Up Announcement!
      if (
        guestGateWillFollowThisSong &&
        !this.trackCompletionLocked &&
        !this.recoveryInProgress &&
        dur > 10 &&
        remaining <= COMMERCIAL_OUTRO_BLEND_SEC &&
        remaining > 0.15
      ) {
        void this.triggerSeamlessGuestGateAtSongTail(this.sessionToken, deck);
        return;
      }

      // 2B. Member Song 3 -> Commercial Break ZERO-GAP Seamless Launch (fade final 2.4s tail straight into pre-buffered commercial!)
      if (
        breakWillFollowThisSong &&
        !this.trackCompletionLocked &&
        !this.recoveryInProgress &&
        dur > 10 &&
        remaining <= COMMERCIAL_OUTRO_BLEND_SEC &&
        remaining > 0.15
      ) {
        void this.triggerSeamlessBreakAtSongTail(this.sessionToken, deck);
        return;
      }
    }

    // 3. Song -> Song 15-Second Continuous Smooth DJ Mix & Blend!
    // Runs on Desktop, Android (foreground AND background), and iOS foreground.
    // On locked/backgrounded iOS (`iosNativeAudioMode && isHidden`), skips dual-deck and falls back
    // to our zero-await single-deck `onended` handoff so iOS background playback never drops.
    const canCrossfadeSongs =
      (!this.iosNativeAudioMode || !isHidden) &&
      this.crossfadeSkippedForTrackId !== deck.track.id;

    if (
      canCrossfadeSongs &&
      !guestGateWillFollowThisSong &&
      !breakWillFollowThisSong &&
      !this.crossfadeInProgress &&
      !this.trackCompletionLocked &&
      !this.recoveryInProgress &&
      xfadeSec >= 1.5 &&
      dur > xfadeSec + 8 &&
      remaining <= xfadeSec &&
      remaining > 0.4
    ) {
      void this.beginCrossfadeToNextSong(this.sessionToken, xfadeSec);
    }

    if (!isHidden) {
      this.emit();
    }
  }

  /**
   * Smoothly fades out the last 2.4s of Song 3 while IMMEDIATELY starting the pre-synthesized
   * commercial break — ZERO dead air, ZERO pause, ZERO quiet moment!
   */
  private async triggerSeamlessBreakAtSongTail(token: number, outgoingDeck: MusicDeck): Promise<void> {
    if (this.sessionToken !== token || this.trackCompletionLocked || !this.listenerPowerOn) return;
    this.trackCompletionLocked = true;
    this.stopTickLoop();

    const finishedTrack = this.currentTrack;
    this.completedSongsSinceBreak += 1;
    this.totalSongsPlayed += 1;

    if (finishedTrack) {
      this.postHealthTelemetry({
        kind: 'success',
        stationId: this.activeStationId,
        track: {
          id: finishedTrack.id,
          title: finishedTrack.title,
          artistName: finishedTrack.artistName,
          audioUrl: finishedTrack.audioUrl,
        },
      });
    }

    // Smoothly fade out the last 2.2s of Song 3 underneath Chancellor's opening word
    outgoingDeck.audio.onended = null;
    outgoingDeck.audio.onerror = null;
    const fadeStartMs = Date.now();
    const fadeMs = 2200;
    const fadeOutTail = () => {
      if (this.sessionToken !== token) return;
      const p = Math.min(1, (Date.now() - fadeStartMs) / fadeMs);
      this.setDeckGain(outgoingDeck, Math.cos(p * Math.PI * 0.5) * 0.45, 0);
      if (p < 1) {
        setTimeout(fadeOutTail, 60);
      } else {
        outgoingDeck.audio.pause();
        this.setDeckGain(outgoingDeck, 0, 0);
      }
    };
    fadeOutTail();

    await this.runCommercialBreak(token, true);
  }

  /**
   * Proactively pre-synthesizes DJ Chancellor's spoken Sign-Up Invitation while a guest's
   * 3rd free song still has ~45s left so it starts immediately at 0ms when Song 3 finishes!
   */
  private prepareGuestSignupGateAnnouncement(token: number): Promise<void> {
    if (this.preparedGuestGateAudio) return Promise.resolve();
    if (this.prepareGuestGatePromise) return this.prepareGuestGatePromise;

    let job: Promise<void> | null = null;
    job = (async () => {
      try {
        const body = await this.fetchChancellorTtsWithRetry({
          segmentType: 'guest-signup-gate',
          stationId: this.activeStationId,
        });
        if (this.sessionToken !== token) return;

        let predecodedBlobUrl: string | null = null;
        if (body?.audioUrl && body.audioUrl.startsWith('data:audio/')) {
          predecodedBlobUrl = dataUriToBlobUrl(body.audioUrl);
        }

        this.preparedGuestGateAudio = {
          script: body?.script || GUEST_RADIO_SIGNUP_ANNOUNCEMENT,
          audioUrl: body?.audioUrl || null,
          predecodedBlobUrl,
          modelUsed: body?.modelUsed || null,
        };
      } catch {
        // Non-fatal: runGuestSignupGate will synthesize on-demand
      } finally {
        if (job && this.prepareGuestGatePromise === job) {
          this.prepareGuestGatePromise = null;
        }
      }
    })();

    this.prepareGuestGatePromise = job;
    return job;
  }

  /**
   * Smoothly fades out the last 2.2s of a guest's 3rd free song right into DJ Chancellor's
   * spoken invitation to create a free ChanceTEK One account.
   */
  private async triggerSeamlessGuestGateAtSongTail(token: number, outgoingDeck: MusicDeck): Promise<void> {
    if (this.sessionToken !== token || this.trackCompletionLocked || !this.listenerPowerOn) return;
    this.trackCompletionLocked = true;
    this.stopTickLoop();

    const finishedTrack = this.currentTrack;
    this.completedSongsSinceBreak += 1;
    this.totalSongsPlayed += 1;

    if (finishedTrack) {
      recordGuestRadioSongCompleted(finishedTrack.id, this.activeStationId);
      this.postHealthTelemetry({
        kind: 'success',
        stationId: this.activeStationId,
        track: {
          id: finishedTrack.id,
          title: finishedTrack.title,
          artistName: finishedTrack.artistName,
          audioUrl: finishedTrack.audioUrl,
        },
      });
    } else {
      recordGuestRadioSongCompleted(undefined, this.activeStationId);
    }

    // Smoothly fade out the last 2.2s tail of Song 3 underneath Chancellor's opening word
    outgoingDeck.audio.onended = null;
    outgoingDeck.audio.onerror = null;
    const fadeStartMs = Date.now();
    const fadeMs = 2200;
    const fadeOutTail = () => {
      if (this.sessionToken !== token) return;
      const p = Math.min(1, (Date.now() - fadeStartMs) / fadeMs);
      this.setDeckGain(outgoingDeck, Math.cos(p * Math.PI * 0.5) * 0.45, 0);
      if (p < 1) {
        setTimeout(fadeOutTail, 60);
      } else {
        outgoingDeck.audio.pause();
        this.setDeckGain(outgoingDeck, 0, 0);
      }
    };
    fadeOutTail();

    await this.runGuestSignupGate(token, true);
  }

  /**
   * Enters the Shared Radio 3-Song Guest Preview Sign-Up Gate:
   * DJ Chancellor audibly invites the listener to create a free ChanceTEK One account to keep
   * listening to Neo Soul and R&B, then holds the station cleanly at `phase = 'guest-gate'`.
   */
  private async runGuestSignupGate(token: number, keepOutgoingTailFading = false): Promise<void> {
    if (this.sessionToken !== token) return;

    if (!keepOutgoingTailFading && !this.nativeMobileAudioMode) {
      this.stopAllAudioElements();
    } else if (!this.nativeMobileAudioMode) {
      stopChancellorVoice();
    }

    this.phase = 'guest-gate';
    this.listenerPowerOn = true; // Stay live while Chancellor delivers the spoken invitation
    this.chancellorSpeaking = true;
    this.activeCommercialTitle = 'Create Your Free ChanceTEK One Account';
    this.chancellorSegmentLabel = 'Chancellor — Continue Listening on ChanceTEK One';
    this.chancellorScript = GUEST_RADIO_SIGNUP_ANNOUNCEMENT;
    this.statusNotice = GUEST_RADIO_SIGNUP_GATE_MESSAGE;
    this.appendLog(
      'system',
      'Free 3-Song Guest Preview Complete',
      GUEST_RADIO_SIGNUP_ANNOUNCEMENT
    );
    this.updateAnnouncementMediaSession(this.chancellorSegmentLabel);
    this.emit();

    if (!this.preparedGuestGateAudio && this.prepareGuestGatePromise) {
      if (this.nativeMobileAudioMode) {
        this.engageMobileDeckKeepalive(token);
      }
      try {
        await Promise.race([
          this.prepareGuestGatePromise,
          new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
        ]);
      } catch { }
      if (this.sessionToken !== token) return;
    }

    const prepared = this.preparedGuestGateAudio;
    this.preparedGuestGateAudio = null;
    this.prepareGuestGatePromise = null;

    if (this.config.ttsEnabled) {
      if (prepared && (prepared.predecodedBlobUrl || prepared.audioUrl)) {
        await this.withMobileVoiceDeck(async (mobileEl) => {
          let playback = await playChancellorAudioOrFallback({
            audioUrl: prepared.predecodedBlobUrl || prepared.audioUrl,
            script: prepared.script,
            volume: this.volume,
            isMuted: this.isMuted,
            speed: this.config.chancellorVoiceSpeed,
            allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
            nearEndLeadSec: 0,
            primaryAudioElement: mobileEl,
            skipInitialPause: Boolean(mobileEl),
            skipClientMastering: Boolean(mobileEl),
            fallbackAudioElement: this.getUnlockedVoiceFallbackAudio(),
          });

          if (!playback.played && this.sessionToken === token && prepared.predecodedBlobUrl && prepared.audioUrl) {
            playback = await playChancellorAudioOrFallback({
              audioUrl: prepared.audioUrl,
              script: prepared.script,
              volume: this.volume,
              isMuted: this.isMuted,
              speed: this.config.chancellorVoiceSpeed,
              allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
              nearEndLeadSec: 0,
              primaryAudioElement: mobileEl,
              skipInitialPause: Boolean(mobileEl),
              skipClientMastering: Boolean(mobileEl),
              fallbackAudioElement: this.getUnlockedVoiceFallbackAudio(),
            });
          }
        });

        if (prepared.predecodedBlobUrl) {
          try {
            URL.revokeObjectURL(prepared.predecodedBlobUrl);
          } catch { }
        }
      } else {
        await this.speakChancellorSegment(token, {
          segmentType: 'guest-signup-gate',
          stationId: this.activeStationId,
        });
      }
    }

    if (this.sessionToken !== token) return;

    this.stopAllAudioElements();
    this.chancellorSpeaking = false;
    this.listenerPowerOn = false;
    this.phase = 'guest-gate';
    this.setMusicDuck(1);
    this.syncTtsConfigMetrics();
    this.emit();
  }

  private async beginCrossfadeToNextSong(token: number, xfadeSec: number): Promise<void> {
    if (!this.decks || this.crossfadeInProgress || this.sessionToken !== token || !this.listenerPowerOn) {
      return;
    }

    const outDeckId = this.activeDeckId;
    const inDeckId: 'A' | 'B' = outDeckId === 'A' ? 'B' : 'A';
    const outDeck = this.decks[outDeckId];
    const inDeck = this.decks[inDeckId];
    const completedTrack = outDeck.track;

    // Reuse pre-buffered standby track if available (0ms instant start!)
    let nextTrack: EligibleRadioTrack | null = null;
    let nextUrl: string | null = null;
    if (this.preloadedNext && this.preloadedNext.forActiveTrackId === completedTrack?.id) {
      nextTrack = this.preloadedNext.track;
      nextUrl = this.preloadedNext.playableUrl;
      this.preloadedNext = null;
    } else {
      nextTrack = this.popNextTrack(this.currentTrack?.id);
    }

    if (!nextTrack) return;

    this.crossfadeInProgress = true;
    this.trackCompletionLocked = true;
    this.phase = 'crossfading';
    let resolvedUrl = nextUrl || '';

    try {
      resolvedUrl = resolvedUrl || (await this.resolvePlayableTrackUrl(nextTrack));
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      inDeck.track = nextTrack;
      inDeck.audio.onended = null;
      inDeck.audio.onerror = null;
      inDeck.audio.ontimeupdate = null;
      inDeck.audio.oncanplay = null;
      inDeck.audio.loop = false;
      inDeck.audio.muted = Boolean(this.isMuted);
      if (inDeck.loadedUrl !== resolvedUrl || inDeck.audio.src !== resolvedUrl) {
        inDeck.loadedUrl = resolvedUrl;
        inDeck.audio.src = resolvedUrl;
        if (!this.nativeMobileAudioMode) {
          inDeck.audio.load();
        }
      }
      // Start incoming track smoothly underneath with subtle DJ bass trim
      this.setDeckGain(inDeck, 0.02, -5);

      await inDeck.audio.play();
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      inDeck.autoplayUnlocked = true;

      // Mark outgoing song as completed (Song 1 -> 2, or Song 2 -> 3)
      this.completedSongsSinceBreak += 1;
      this.totalSongsPlayed += 1;
      if (this.isGuestPreviewEnforced()) {
        recordGuestRadioSongCompleted(completedTrack?.id, this.activeStationId);
      }
      if (completedTrack) {
        this.postHealthTelemetry({
          kind: 'success',
          stationId: this.activeStationId,
          track: {
            id: completedTrack.id,
            title: completedTrack.title,
            artistName: completedTrack.artistName,
            audioUrl: completedTrack.audioUrl,
          },
        });
      }

      // Compute exact crossfade duration clamped to remaining time on outgoing track
      const outDur = Number.isFinite(outDeck.audio.duration) ? outDeck.audio.duration : completedTrack?.duration || 0;
      const outRem = outDur > 0 ? Math.max(2, outDur - (outDeck.audio.currentTime || 0)) : xfadeSec;
      const effectiveSec = Math.max(2, Math.min(xfadeSec, outRem));

      this.activeCrossfade = {
        token,
        outDeckId,
        inDeckId,
        outTrack: completedTrack,
        inTrack: nextTrack,
        startedAtMs: Date.now(),
        durationMs: Math.round(effectiveSec * 1000),
        xfadeSec: Math.round(effectiveSec * 10) / 10,
      };

      // Update lock screen & Now Playing metadata cleanly as incoming song blends in
      this.currentTrack = nextTrack;
      this.updateMediaSession(nextTrack);
      this.emit();

      // Pre-synthesize Chancellor's live DJ song-intro DURING the 15s blend (only if not already
      // pre-buffered and when live voiceover over music is allowed on this device/visibility state)
      const isHiddenNow = typeof document !== 'undefined' && document.hidden;
      const canOverlayVoiceOnDevice =
        !this.nativeMobileAudioMode || (!this.iosNativeAudioMode && !isHiddenNow);
      const willVoiceOverlay =
        canOverlayVoiceOnDevice &&
        this.config.ttsEnabled &&
        this.lastAnnouncedTrackId !== nextTrack.id &&
        (this.config.djIntroFrequency === 'every-song' ||
          (this.config.djIntroFrequency === 'selective' && this.completedSongsSinceBreak === 2));

      if (
        willVoiceOverlay &&
        this.preparedSongIntro?.forTrackId !== nextTrack.id &&
        this.prepareSongIntroForId !== nextTrack.id
      ) {
        this.prepareSongIntroForId = nextTrack.id;
        this.preparedSongIntro = null;
        const introPromise = this.fetchChancellorTtsWithRetry({
          segmentType: 'song-intro',
          stationId: this.activeStationId,
          previousTrack: completedTrack
            ? { title: completedTrack.title, artistName: completedTrack.artistName }
            : undefined,
          upcomingTrack: {
            title: nextTrack.title,
            artistName: nextTrack.artistName,
            albumTitle: nextTrack.albumTitle,
            genre: nextTrack.subgenre,
          },
        }).then((body) => {
          if (this.sessionToken === token && body) {
            const predecodedBlobUrl =
              body.audioUrl && body.audioUrl.startsWith('data:audio/')
                ? dataUriToBlobUrl(body.audioUrl)
                : null;
            this.preparedSongIntro = { forTrackId: nextTrack.id, body, predecodedBlobUrl };
          }
          return body;
        }).catch(() => null);
        this.prepareSongIntroPromise = introPromise;
      }
    } catch {
      this.crossfadeInProgress = false;
      this.activeCrossfade = null;
      this.trackCompletionLocked = false;
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      // CRITICAL ZERO-CUTOFF GUARD: if `inDeck.play()` failed (e.g. strict OS background policy)
      // while `outDeck` is STILL smoothly playing its last 15s, let `outDeck` finish naturally and
      // seamlessly hand off on `onended` instead of cutting off the song!
      if (!outDeck.audio.paused && !outDeck.audio.ended) {
        this.phase = 'playing';
        this.crossfadeSkippedForTrackId = completedTrack?.id || null;
        if (resolvedUrl || nextTrack) {
          this.preloadedNext = {
            forActiveTrackId: completedTrack?.id || '',
            deckId: outDeckId,
            track: nextTrack,
            playableUrl: resolvedUrl || '',
          };
        }
        this.emit();
        return;
      }
      await this.playTrackOnActiveDeck(nextTrack, token, true);
    }
  }

  /**
   * Advances the 15-second S-curve equal-power DJ mix & blend based on real wall-clock elapsed time.
   * Driven by BOTH setInterval AND native audio `timeupdate` so it remains silky-smooth even when
   * mobile PWAs lock the screen or throttle timers!
   */
  private advanceActiveCrossfade(): void {
    const xf = this.activeCrossfade;
    if (!xf || !this.decks || this.sessionToken !== xf.token || !this.listenerPowerOn) return;

    const outDeck = this.decks[xf.outDeckId];
    const inDeck = this.decks[xf.inDeckId];
    const elapsed = Date.now() - xf.startedAtMs;
    const p = Math.max(0, Math.min(1, elapsed / xf.durationMs));

    // Smoothstep S-curve equal-power DJ blend (zero volume dip, zero abrupt drop, velvet mix!)
    const s = p * p * (3 - 2 * p);
    const outGain = Math.cos(s * Math.PI * 0.5);
    const inGain = Math.sin(s * Math.PI * 0.5);

    // Subtle DJ Bass-Swap EQ on Desktop Web Audio (prevents clashing basslines during 15s blend)
    const outBassDb = p > 0.35 ? -6 * ((p - 0.35) / 0.65) : 0;
    const inBassDb = p < 0.6 ? -5 * (1 - p / 0.6) : 0;

    this.setDeckGain(outDeck, outGain, outBassDb);
    this.setDeckGain(inDeck, inGain, inBassDb);

    if (p >= 1 || outDeck.audio.ended) {
      this.finalizeActiveCrossfade();
    }
  }

  private finalizeActiveCrossfade(): void {
    const xf = this.activeCrossfade;
    if (!xf || !this.decks || this.sessionToken !== xf.token) return;
    this.activeCrossfade = null;

    const outDeck = this.decks[xf.outDeckId];
    const inDeck = this.decks[xf.inDeckId];

    outDeck.audio.onended = null;
    outDeck.audio.onerror = null;
    outDeck.audio.pause();
    this.setDeckGain(outDeck, 0, 0);
    this.setDeckGain(inDeck, 1, 0);

    this.activeDeckId = xf.inDeckId;
    this.currentTrack = xf.inTrack;
    this.phase = 'playing';
    this.pendingStationNotice = null;
    this.statusNotice = null;
    this.crossfadeInProgress = false;
    this.crossfadeSkippedForTrackId = null;
    this.trackCompletionLocked = false;
    this.lastObservedCurrentTime = inDeck.audio.currentTime || 0;
    this.lastProgressChangeMs = Date.now();
    this.recordTrackHistory(xf.inTrack);
    this.appendLog(
      'song',
      `${xf.inTrack.title} — ${xf.inTrack.artistName}`,
      `Smooth ${xf.xfadeSec}s DJ mix & blend · ${xf.inTrack.subgenre}${xf.inTrack.releaseYear ? ` (${xf.inTrack.releaseYear})` : ''} · ${xf.inTrack.bpm} BPM`
    );
    this.updateMediaSession(xf.inTrack);
    this.attachDeckLifecycleListeners(inDeck, xf.inTrack, xf.token);
    if (this.nativeMobileAudioMode) {
      // Immediately pre-buffer Song 3's Commercial Break (or next song) right when the blend completes!
      this.scheduleMobileProactivePreload(xf.inTrack.id, xf.token);
    }
    this.emit();

    // Optional live DJ voiceover over the smooth song intro (ducks music gently — ZERO silence!)
    // On mobile background (`document.hidden`) or iOS native audio (where volume is read-only),
    // never pause the music or wake a separate voice element so background playback stays 100% uninterrupted.
    const isHiddenNow = typeof document !== 'undefined' && document.hidden;
    const canOverlayVoice =
      !this.nativeMobileAudioMode || (!this.iosNativeAudioMode && !isHiddenNow);
    const shouldVoiceOverlay =
      canOverlayVoice &&
      this.config.ttsEnabled &&
      this.lastAnnouncedTrackId !== xf.inTrack.id &&
      (this.config.djIntroFrequency === 'every-song' ||
        (this.config.djIntroFrequency === 'selective' && this.completedSongsSinceBreak === 2));

    if (shouldVoiceOverlay) {
      this.lastAnnouncedTrackId = xf.inTrack.id;
      void this.playLiveVoiceoverOverMusic(xf.token, xf.outTrack, xf.inTrack);
    } else if (this.preparedSongIntro && this.preparedSongIntro.forTrackId === xf.inTrack.id) {
      if (this.preparedSongIntro.predecodedBlobUrl) {
        try {
          URL.revokeObjectURL(this.preparedSongIntro.predecodedBlobUrl);
        } catch { }
      }
      this.preparedSongIntro = null;
      this.prepareSongIntroForId = null;
      this.prepareSongIntroPromise = null;
    }
  }

  /**
   * Delivers Chancellor's live song intro right while the beginning of the song is playing:
   * NEVER pauses the music — smoothly lowers the song down to ~9% (-21 dB + vocal pocket EQ)
   * while DJ Chancellor speaks loudly over the intro, then smoothly turns the music back up
   * to 100% right after the announcement completes!
   */
  private async playLiveVoiceoverOverMusic(
    token: number,
    prevTrack: EligibleRadioTrack | null,
    nextTrack: EligibleRadioTrack
  ): Promise<void> {
    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;

    let predecodedBlobUrl: string | null = null;
    try {
      let body: any = null;
      if (this.preparedSongIntro && this.preparedSongIntro.forTrackId === nextTrack.id) {
        body = this.preparedSongIntro.body;
        predecodedBlobUrl = this.preparedSongIntro.predecodedBlobUrl || null;
        this.preparedSongIntro = null;
        this.prepareSongIntroForId = null;
        this.prepareSongIntroPromise = null;
      } else if (this.prepareSongIntroForId === nextTrack.id && this.prepareSongIntroPromise) {
        body = await this.prepareSongIntroPromise;
        predecodedBlobUrl = this.preparedSongIntro?.predecodedBlobUrl || null;
        this.preparedSongIntro = null;
        this.prepareSongIntroForId = null;
        this.prepareSongIntroPromise = null;
      } else {
        body = await this.fetchChancellorTtsWithRetry({
          segmentType: 'song-intro',
          stationId: this.activeStationId,
          previousTrack: prevTrack
            ? { title: prevTrack.title, artistName: prevTrack.artistName }
            : undefined,
          upcomingTrack: {
            title: nextTrack.title,
            artistName: nextTrack.artistName,
            albumTitle: nextTrack.albumTitle,
            genre: nextTrack.subgenre,
          },
        });
      }

      if (this.sessionToken !== token || !this.listenerPowerOn || this.phase !== 'playing') return;
      if (!body?.audioUrl && !this.config.allowBrowserVoiceFallback) return;

      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = 'Chancellor — Live DJ Mix Drop';
      if (body?.script) this.chancellorScript = body.script;
      this.ttsMetrics = {
        ...this.ttsMetrics,
        announcementsGenerated: this.ttsMetrics.announcementsGenerated + 1,
        lastGeneratedText: (this.chancellorScript || '').slice(0, 220),
        lastGeneratedAt: new Date().toISOString(),
        lastModelUsed: body?.modelUsed || null,
        djStatus: 'speaking',
      };

      let pausedDeckForIosVoice: HTMLAudioElement | null = null;
      if (this.iosNativeAudioMode && this.decks) {
        // Apple iOS makes HTMLAudioElement.volume read-only (always 1.0!), so a playing song would
        // blast at 100% over DJ Chancellor. Hold the active music deck cleanly for his brief 4s drop,
        // then immediately resume it at full volume once he finishes!
        const activeDeck = this.decks[this.activeDeckId];
        if (activeDeck && !activeDeck.audio.paused) {
          pausedDeckForIosVoice = activeDeck.audio;
          try {
            activeDeck.audio.pause();
          } catch {}
        }
      } else {
        // Desktop & Android: deeply duck the music bed (-26 dB + -10 dB vocal pocket EQ) so
        // Chancellor's broadcast-mastered voice is unmistakable and crystal clear!
        this.animateMusicDuckTo(0.05, 220);
      }
      this.emit();

      try {
        const playback = await playChancellorAudioOrFallback({
          audioUrl: predecodedBlobUrl || body?.audioUrl || null,
          script: this.chancellorScript,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
          nearEndLeadSec: 0,
          skipClientMastering: this.nativeMobileAudioMode,
        });

        if (this.sessionToken === token && playback.played) {
          this.ttsMetrics = {
            ...this.ttsMetrics,
            announcementsPlayed: this.ttsMetrics.announcementsPlayed + 1,
            lastSuccessAt: new Date().toISOString(),
            serviceStatus: playback.mode === 'openai-tts' ? 'ready' : 'fallback',
          };
        }
      } finally {
        if (
          pausedDeckForIosVoice &&
          this.sessionToken === token &&
          this.listenerPowerOn &&
          this.phase === 'playing'
        ) {
          try {
            void pausedDeckForIosVoice.play().catch(() => {});
          } catch {}
        }
      }
    } finally {
      if (predecodedBlobUrl) {
        try {
          URL.revokeObjectURL(predecodedBlobUrl);
        } catch {}
      }
      if (this.sessionToken === token && this.phase !== 'commercial-break' && this.phase !== 'guest-gate') {
        // Smoothly turn the music right back up to 100% after the announcement completes!
        this.animateMusicDuckTo(1, 1050);
        this.chancellorSpeaking = false;
        this.syncTtsConfigMetrics();
        this.emit();
      }
    }
  }

  private async handleActiveTrackCompleted(token: number): Promise<void> {
    if (this.sessionToken !== token || this.trackCompletionLocked || !this.listenerPowerOn) return;
    this.trackCompletionLocked = true;
    this.stopTickLoop();

    const finishedTrack = this.currentTrack;
    this.completedSongsSinceBreak += 1;
    this.totalSongsPlayed += 1;

    if (finishedTrack) {
      this.postHealthTelemetry({
        kind: 'success',
        stationId: this.activeStationId,
        track: {
          id: finishedTrack.id,
          title: finishedTrack.title,
          artistName: finishedTrack.artistName,
          audioUrl: finishedTrack.audioUrl,
        },
      });
    }

    // Shared AI Radio 3-Song Guest Preview Gate (fallback path if song ended before 2.4s tail)
    if (this.isGuestPreviewEnforced()) {
      const nextGuestState = recordGuestRadioSongCompleted(finishedTrack?.id, this.activeStationId);
      if (nextGuestState.limitReached) {
        await this.runGuestSignupGate(token, this.nativeMobileAudioMode);
        return;
      }
    }

    // CORE REQUIREMENT: Commercial break fires IMMEDIATELY after Song 3 ends!
    if (shouldTriggerCommercialBreak(this.completedSongsSinceBreak, this.config)) {
      await this.runCommercialBreak(token, this.nativeMobileAudioMode);
      return;
    }

    // Immediate zero-gap next track selection
    let nextTrack: EligibleRadioTrack | null = null;
    let preUrl: string | undefined;
    if (this.preloadedNext && this.preloadedNext.forActiveTrackId === finishedTrack?.id) {
      nextTrack = this.preloadedNext.track;
      preUrl = this.preloadedNext.playableUrl;
      this.preloadedNext = null;
    } else {
      nextTrack = this.popNextTrack(finishedTrack?.id);
    }

    if (!nextTrack) {
      this.turnOff();
      return;
    }

    // Mobile single-element continuity: deliver any scheduled DJ Song Intro directly on Deck A
    // RIGHT BEFORE swapping Deck A into the next song — ZERO background pause, ZERO competing music!
    const shouldMobileIntro =
      this.nativeMobileAudioMode &&
      this.config.ttsEnabled &&
      this.lastAnnouncedTrackId !== nextTrack.id &&
      (this.config.djIntroFrequency === 'every-song' ||
        (this.config.djIntroFrequency === 'selective' && this.completedSongsSinceBreak === 2));

    if (shouldMobileIntro) {
      this.lastAnnouncedTrackId = nextTrack.id;
      const handedOff = await this.playMobileSingleElementSongIntro(
        token,
        finishedTrack,
        nextTrack,
        preUrl
      );
      if (
        handedOff ||
        this.sessionToken !== token ||
        !this.listenerPowerOn ||
        !this.config.stationEnabled
      ) {
        return;
      }
    }

    if (this.nativeMobileAudioMode && preUrl) {
      this.startTrackSynchronouslyOnMobileDeck(nextTrack, preUrl, token);
      return;
    }

    if (this.nativeMobileAudioMode) {
      this.engageMobileDeckKeepalive(token);
    }
    await this.playTrackOnActiveDeck(nextTrack, token, false, preUrl);
  }

  /**
   * Plays a pre-buffered DJ Chancellor Song Intro directly on Deck A on mobile phones (iOS/Android)
   * right between tracks with ZERO `await`s before `Deck A.play()` AND synchronous `onEndedSync`
   * handoff directly into `nextTrack` — keeping the single OS background audio session 100% continuous
   * even when the listener is in another app or the phone screen is locked!
   */
  private async playMobileSingleElementSongIntro(
    token: number,
    prevTrack: EligibleRadioTrack | null,
    nextTrack: EligibleRadioTrack,
    preResolvedNextUrl?: string
  ): Promise<boolean> {
    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) {
      return false;
    }

    let body: any = null;
    let predecodedBlobUrl: string | null = null;
    let handedOffNextTrack = false;
    let resolvedNextUrl = preResolvedNextUrl || '';
    if (!resolvedNextUrl) {
      void this.resolvePlayableTrackUrl(nextTrack).then((u) => {
        if (u) resolvedNextUrl = u;
      });
    }

    try {
      if (this.preparedSongIntro && this.preparedSongIntro.forTrackId === nextTrack.id) {
        body = this.preparedSongIntro.body;
        predecodedBlobUrl = this.preparedSongIntro.predecodedBlobUrl || null;
        this.preparedSongIntro = null;
        this.prepareSongIntroForId = null;
        this.prepareSongIntroPromise = null;
      } else if (this.prepareSongIntroForId === nextTrack.id && this.prepareSongIntroPromise) {
        // Keep Deck A actively playing silent PCM while waiting for the in-flight intro synthesis
        this.engageMobileDeckKeepalive(token);
        body = await Promise.race([
          this.prepareSongIntroPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
        predecodedBlobUrl = this.preparedSongIntro?.predecodedBlobUrl || null;
        this.preparedSongIntro = null;
        this.prepareSongIntroForId = null;
        this.prepareSongIntroPromise = null;
      } else {
        // Cold fallback: keep Deck A alive with silent PCM while fetching TTS quickly (max 5s)
        this.engageMobileDeckKeepalive(token);
        body = await Promise.race([
          this.fetchChancellorTtsWithRetry({
            segmentType: 'song-intro',
            stationId: this.activeStationId,
            previousTrack: prevTrack
              ? { title: prevTrack.title, artistName: prevTrack.artistName }
              : undefined,
            upcomingTrack: {
              title: nextTrack.title,
              artistName: nextTrack.artistName,
              albumTitle: nextTrack.albumTitle,
              genre: nextTrack.subgenre,
            },
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
      }

      if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) {
        return false;
      }
      if (!body?.audioUrl && !predecodedBlobUrl && !this.config.allowBrowserVoiceFallback) {
        return false;
      }

      this.phase = 'dj-intro';
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = 'Chancellor — Live DJ Mix Drop';
      if (body?.script) this.chancellorScript = body.script;
      this.ttsMetrics = {
        ...this.ttsMetrics,
        announcementsGenerated: this.ttsMetrics.announcementsGenerated + 1,
        lastGeneratedText: (this.chancellorScript || '').slice(0, 220),
        lastGeneratedAt: new Date().toISOString(),
        lastModelUsed: body?.modelUsed || null,
        djStatus: 'speaking',
      };
      this.updateAnnouncementMediaSession(`Up Next: ${nextTrack.title} · DJ Chancellor`);
      this.emit();

      const playback = await this.withMobileVoiceDeck((mobileEl) =>
        playChancellorAudioOrFallback({
          audioUrl: predecodedBlobUrl || body?.audioUrl || null,
          script: this.chancellorScript,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
          nearEndLeadSec: 0,
          primaryAudioElement: mobileEl,
          skipInitialPause: Boolean(mobileEl),
          skipClientMastering: Boolean(mobileEl),
          onEndedSync: mobileEl
            ? () => {
                if (resolvedNextUrl) {
                  handedOffNextTrack = this.startTrackSynchronouslyOnMobileDeck(
                    nextTrack,
                    resolvedNextUrl,
                    token
                  );
                  return handedOffNextTrack;
                }
                return false;
              }
            : undefined,
        })
      );

      if (this.sessionToken === token && playback.played) {
        this.ttsMetrics = {
          ...this.ttsMetrics,
          announcementsPlayed: this.ttsMetrics.announcementsPlayed + 1,
          lastSuccessAt: new Date().toISOString(),
          serviceStatus: playback.mode === 'openai-tts' ? 'ready' : 'fallback',
        };
      }
      return handedOffNextTrack;
    } finally {
      if (predecodedBlobUrl) {
        try {
          URL.revokeObjectURL(predecodedBlobUrl);
        } catch {}
      }
      if (this.sessionToken === token) {
        this.chancellorSpeaking = false;
        this.syncTtsConfigMetrics();
        this.emit();
      }
    }
  }

  // ── Zero-Gap Automated Commercial Break (Immediate Start + Seamless Song 4 Blend) ─

  private async runCommercialBreak(token: number, keepOutgoingTailFading = false): Promise<void> {
    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;

    if (!keepOutgoingTailFading && !this.nativeMobileAudioMode) {
      this.stopAllAudioElements();
    } else if (!this.nativeMobileAudioMode) {
      stopChancellorVoice();
    }

    this.phase = 'commercial-break';
    this.chancellorSpeaking = true;
    this.totalCommercialBreaks += 1;
    this.completedSongsSinceBreak = 0;

    this.postHealthTelemetry({ kind: 'break-aired', stationId: this.activeStationId });

    // If proactive pre-synthesis is STILL finishing its final milliseconds, keep Deck A alive
    // with silent PCM on mobile so iOS/Android NEVER suspend the background tab while awaiting!
    if (!this.preparedBreak && this.prepareBreakPromise) {
      if (this.nativeMobileAudioMode) {
        this.engageMobileDeckKeepalive(token);
      }
      try {
        await Promise.race([
          this.prepareBreakPromise,
          new Promise<void>((resolve) => setTimeout(resolve, 12_000)),
        ]);
      } catch { }
      if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
    }

    // Consume proactively prepared break (0ms latency!) if available for this station
    const prepared =
      this.preparedBreak && this.preparedBreak.stationId === this.activeStationId
        ? this.preparedBreak
        : null;
    this.preparedBreak = null;
    this.prepareBreakInFlightForId = null;
    this.prepareBreakPromise = null;

    const history = this.getActiveHistory();
    const spot =
      prepared?.spot ||
      pickNextApprovedCommercial(this.config.commercials, history.recentCommercialIds);

    if (spot) {
      history.recentCommercialIds = [
        spot.id,
        ...history.recentCommercialIds.filter((id) => id !== spot.id),
      ].slice(0, 12);
      this.saveActiveHistory();
    }

    this.activeCommercialTitle = spot?.title || 'ChanceTEK One AI Internet Radio Station ID';
    this.chancellorSegmentLabel = `Commercial Break · ${this.activeCommercialTitle}`;

    let dailyBriefing: CommercialDailyBriefingPayload | null = prepared?.dailyBriefing || null;
    if (prepared === null && shouldIncludeDailyBriefingInBreak(this.totalCommercialBreaks)) {
      if (
        !this.dailyBriefingReport?.available ||
        Date.now() - this.dailyBriefingFetchedAtMs > 10 * 60 * 1000
      ) {
        if (this.nativeMobileAudioMode) {
          this.engageMobileDeckKeepalive(token);
        }
        await Promise.race([
          this.refreshDailyBriefingFeed(),
          new Promise<void>((resolve) => setTimeout(resolve, 3500)),
        ]);
        if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
      }
      dailyBriefing = this.pickDailyBriefingForBreak(this.totalCommercialBreaks, true);
    } else if (
      prepared?.dailyBriefing?.nationalHeadline &&
      this.dailyBriefingReport?.nationalNews?.length
    ) {
      this.lastNationalNewsIdx =
        (this.lastNationalNewsIdx + 1) % this.dailyBriefingReport.nationalNews.length;
    }

    const includeWeather =
      prepared !== null
        ? prepared.includeWeather
        : !dailyBriefing &&
        this.config.weatherEnabled &&
        this.listenerPrefs.weatherEnabled &&
        Boolean(this.weatherReport?.available);

    let entertainmentItem: VerifiedEntertainmentHeadline | null = prepared?.entertainmentItem || null;
    if (
      prepared === null &&
      !dailyBriefing &&
      this.config.entertainmentEnabled &&
      this.listenerPrefs.entertainmentEnabled &&
      this.entertainmentReport?.available &&
      this.entertainmentReport.items.length > 0
    ) {
      this.lastEntertainmentIdx =
        (this.lastEntertainmentIdx + 1) % this.entertainmentReport.items.length;
      entertainmentItem = this.entertainmentReport.items[this.lastEntertainmentIdx];
    } else if (prepared?.entertainmentItem && this.entertainmentReport?.items.length) {
      this.lastEntertainmentIdx =
        (this.lastEntertainmentIdx + 1) % this.entertainmentReport.items.length;
    }

    const upcomingTrack = prepared?.upcomingTrack || this.popNextTrack(this.currentTrack?.id);
    let resolvedUpcomingUrl = prepared?.upcomingPlayableUrl || '';
    const upcomingUrlPromise = resolvedUpcomingUrl
      ? Promise.resolve(resolvedUpcomingUrl)
      : upcomingTrack
        ? this.resolvePlayableTrackUrl(upcomingTrack).then((u) => {
            if (u) resolvedUpcomingUrl = u;
            return u;
          })
        : Promise.resolve('');

    this.appendLog(
      'commercial',
      this.activeCommercialTitle,
      spot?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding
    );
    if (includeWeather && this.weatherReport) {
      this.appendLog(
        'weather',
        `Weather — ${this.weatherReport.locationLabel}`,
        `${this.weatherReport.temperatureF}°F · ${this.weatherReport.condition}`
      );
    }
    if (entertainmentItem) {
      this.appendLog('entertainment', `Entertainment — ${entertainmentItem.source}`, entertainmentItem.title);
    }
    if (dailyBriefing) {
      const summaryBits: string[] = [];
      if (dailyBriefing.stocks?.length) {
        summaryBits.push(
          dailyBriefing.stocks
            .map((s) => `${s.name} ${s.changePercent >= 0 ? '+' : ''}${s.changePercent.toFixed(1)}%`)
            .join(' · ')
        );
      }
      if (dailyBriefing.crypto?.length) {
        summaryBits.push(
          dailyBriefing.crypto
            .map((c) => `${c.symbol} $${Math.round(c.priceUsd).toLocaleString('en-US')}`)
            .join(' · ')
        );
      }
      if (dailyBriefing.nationalHeadline) {
        summaryBits.push(dailyBriefing.nationalHeadline.title);
      }
      if (summaryBits.length > 0) {
        this.appendLog('entertainment', 'Daily Markets, Crypto & National News', summaryBits.join(' | '));
      }
    }

    if (prepared?.script) {
      this.chancellorScript = prepared.script;
    }
    this.updateAnnouncementMediaSession(this.chancellorSegmentLabel);
    this.emit();

    // Let DJ Chancellor finish his entire commercial announcement completely clearly before Song 4 drops in
    // (0s lead guarantees Song 4 NEVER competes with his closing words on iOS, Android, or Desktop!)
    const breakNearEndLead = 0;
    let nextSongStarted = false;
    const launchNextSongSmoothly = () => {
      if (nextSongStarted || !upcomingTrack || this.sessionToken !== token || !this.listenerPowerOn) return;
      nextSongStarted = true;
      if (this.chancellorSpeaking) {
        this.setMusicDuck(0.12);
      }
      // Promote standby deck (already pre-loaded!) to active deck
      this.activeDeckId = this.activeDeckId === 'A' ? 'B' : 'A';
      void upcomingUrlPromise.then((url) => {
        if (this.sessionToken !== token || !this.listenerPowerOn) return;
        void this.playTrackOnActiveDeck(upcomingTrack, token, true, url || undefined);
      });
    };

    // Mobile single-element synchronous handoff: fires INSIDE commercial's `el.onended` stack
    // with ZERO `await`s so Song 4 starts seamlessly in background tabs & lock screen!
    const mobileCommercialEndedSync = this.nativeMobileAudioMode
      ? () => {
          if (
            nextSongStarted ||
            !upcomingTrack ||
            !resolvedUpcomingUrl ||
            this.sessionToken !== token ||
            !this.listenerPowerOn
          ) {
            return false;
          }
          const started = this.startTrackSynchronouslyOnMobileDeck(
            upcomingTrack,
            resolvedUpcomingUrl,
            token
          );
          if (started) {
            nextSongStarted = true;
          }
          return started;
        }
      : undefined;

    if (spot?.audioUrl) {
      if (this.config.ttsEnabled) {
        await this.speakChancellorSegment(token, {
          segmentType: 'commercial-break',
          stationId: this.activeStationId,
          commercialIntroOnly: true,
        });
      }
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      const spotHasTrailingReport = Boolean(
        this.config.ttsEnabled && (includeWeather || entertainmentItem || dailyBriefing)
      );
      await this.withMobileVoiceDeck((mobileEl) =>
        playChancellorAudioOrFallback({
          audioUrl: spot.audioUrl,
          script: spot.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
          nearEndLeadSec: spotHasTrailingReport ? 0 : breakNearEndLead,
          onNearEnd: spotHasTrailingReport || this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
          onEndedSync: spotHasTrailingReport ? undefined : mobileCommercialEndedSync,
          primaryAudioElement: mobileEl,
          skipInitialPause: Boolean(mobileEl),
          skipClientMastering: Boolean(mobileEl),
        })
      );
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (spotHasTrailingReport) {
        await this.speakChancellorSegment(
          token,
          {
            segmentType: 'commercial-break',
            stationId: this.activeStationId,
            weather: includeWeather ? this.weatherReport : null,
            entertainment: entertainmentItem,
            dailyBriefing: dailyBriefing || false,
            upcomingTrack: upcomingTrack
              ? {
                title: upcomingTrack.title,
                artistName: upcomingTrack.artistName,
                albumTitle: upcomingTrack.albumTitle,
                genre: upcomingTrack.subgenre,
              }
              : undefined,
          },
          {
            nearEndLeadSec: breakNearEndLead,
            onNearEnd: this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
            onEndedSync: mobileCommercialEndedSync,
          }
        );
      }
    } else if (prepared && (prepared.predecodedBlobUrl || prepared.audioUrl)) {
      // INSTANT 0ms PRE-DECODED COMMERCIAL PLAYBACK (ZERO FETCH DELAY, ZERO SILENCE, ZERO AWAITS!)
      const nowIso = new Date().toISOString();
      this.ttsMetrics = {
        ...this.ttsMetrics,
        announcementsGenerated: this.ttsMetrics.announcementsGenerated + 1,
        lastGeneratedText: prepared.script.slice(0, 220),
        lastGeneratedAt: nowIso,
        lastModelUsed: prepared.modelUsed,
        lastError: prepared.ttsError,
        serviceStatus: 'ready',
        djStatus: 'speaking',
      };
      this.emit();

      const playback = await this.withMobileVoiceDeck(async (mobileEl) => {
        let res = await playChancellorAudioOrFallback({
          audioUrl: prepared.predecodedBlobUrl || prepared.audioUrl,
          script: prepared.script,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
          nearEndLeadSec: breakNearEndLead,
          onNearEnd: this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
          onEndedSync: mobileCommercialEndedSync,
          primaryAudioElement: mobileEl,
          skipInitialPause: Boolean(mobileEl),
          skipClientMastering: Boolean(mobileEl),
          fallbackAudioElement: this.getUnlockedVoiceFallbackAudio(),
        });

        // If pre-decoded Blob URL failed to decode on Safari/mobile, immediately retry raw data URI!
        if (
          !res.played &&
          this.sessionToken === token &&
          this.listenerPowerOn &&
          prepared.predecodedBlobUrl &&
          prepared.audioUrl
        ) {
          res = await playChancellorAudioOrFallback({
            audioUrl: prepared.audioUrl,
            script: prepared.script,
            volume: this.volume,
            isMuted: this.isMuted,
            speed: this.config.chancellorVoiceSpeed,
            allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
            nearEndLeadSec: breakNearEndLead,
            onNearEnd: this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
            onEndedSync: mobileCommercialEndedSync,
            primaryAudioElement: mobileEl,
            skipInitialPause: Boolean(mobileEl),
            skipClientMastering: Boolean(mobileEl),
            fallbackAudioElement: this.getUnlockedVoiceFallbackAudio(),
          });
        }
        return res;
      });

      if (prepared.predecodedBlobUrl) {
        try {
          URL.revokeObjectURL(prepared.predecodedBlobUrl);
        } catch { }
      }

      if (this.sessionToken === token && playback.played) {
        this.ttsMetrics = {
          ...this.ttsMetrics,
          announcementsPlayed: this.ttsMetrics.announcementsPlayed + 1,
          lastSuccessAt: new Date().toISOString(),
          serviceStatus: playback.mode === 'openai-tts' ? 'ready' : 'fallback',
        };
        this.postHealthTelemetry({
          kind: 'tts-metric',
          stationId: this.activeStationId,
          ttsMetrics: this.ttsMetrics,
        });
      } else if (this.sessionToken === token && this.listenerPowerOn && this.config.ttsEnabled) {
        // Last-resort live re-synthesis if pre-buffered clip failed to play
        await this.speakChancellorSegment(
          token,
          {
            segmentType: 'commercial-break',
            stationId: this.activeStationId,
            commercialScript: spot?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
            weather: includeWeather ? this.weatherReport : null,
            entertainment: entertainmentItem,
            dailyBriefing: dailyBriefing || false,
            upcomingTrack: upcomingTrack
              ? {
                title: upcomingTrack.title,
                artistName: upcomingTrack.artistName,
                albumTitle: upcomingTrack.albumTitle,
                genre: upcomingTrack.subgenre,
              }
              : undefined,
          },
          {
            nearEndLeadSec: breakNearEndLead,
            onNearEnd: this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
            onEndedSync: mobileCommercialEndedSync,
          }
        );
      }
    } else if (this.config.ttsEnabled) {
      await this.speakChancellorSegment(
        token,
        {
          segmentType: 'commercial-break',
          stationId: this.activeStationId,
          commercialScript: spot?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
          weather: includeWeather ? this.weatherReport : null,
          entertainment: entertainmentItem,
          upcomingTrack: upcomingTrack
            ? {
              title: upcomingTrack.title,
              artistName: upcomingTrack.artistName,
              albumTitle: upcomingTrack.albumTitle,
              genre: upcomingTrack.subgenre,
            }
            : undefined,
        },
        {
          nearEndLeadSec: breakNearEndLead,
          onNearEnd: this.nativeMobileAudioMode ? undefined : launchNextSongSmoothly,
          onEndedSync: mobileCommercialEndedSync,
        }
      );
    }

    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;

    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    if (!this.nativeMobileAudioMode) {
      this.animateMusicDuckTo(1, 900);
    } else {
      this.duckMultiplier = 1;
    }

    if (!nextSongStarted) {
      if (upcomingTrack) {
        if (this.nativeMobileAudioMode && resolvedUpcomingUrl) {
          this.startTrackSynchronouslyOnMobileDeck(upcomingTrack, resolvedUpcomingUrl, token);
          return;
        }
        if (this.nativeMobileAudioMode) {
          this.engageMobileDeckKeepalive(token);
        }
        const nextUrl = resolvedUpcomingUrl || (await upcomingUrlPromise);
        if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
        if (this.nativeMobileAudioMode && nextUrl) {
          this.startTrackSynchronouslyOnMobileDeck(upcomingTrack, nextUrl, token);
          return;
        }
        if (!this.nativeMobileAudioMode) {
          this.activeDeckId = this.activeDeckId === 'A' ? 'B' : 'A';
        }
        await this.playTrackOnActiveDeck(upcomingTrack, token, !this.nativeMobileAudioMode, nextUrl || undefined);
      } else {
        this.turnOff();
      }
    } else {
      this.syncTtsConfigMetrics();
      this.emit();
    }
  }

  private async fetchChancellorTtsWithRetry(payload: Record<string, any>): Promise<any | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), TTS_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch('/api/ai-radio/chancellor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          return await res.json().catch(() => null);
        }
      } catch {
        clearTimeout(timeoutId);
      }
    }
    return null;
  }

  private async speakChancellorSegment(
    token: number,
    payload: Record<string, any>,
    options?: {
      nearEndLeadSec?: number;
      onNearEnd?: () => void;
      onEndedSync?: (el: HTMLAudioElement) => boolean;
    }
  ): Promise<void> {
    if (
      typeof window === 'undefined' ||
      this.sessionToken !== token ||
      !this.listenerPowerOn ||
      !this.config.stationEnabled
    ) {
      return;
    }

    if (!this.config.ttsEnabled) {
      this.syncTtsConfigMetrics();
      this.emit();
      return;
    }

    this.ttsMetrics = {
      ...this.ttsMetrics,
      djStatus: 'generating',
    };
    this.emit();

    // On mobile, engage silent PCM keepalive synchronously BEFORE awaiting TTS fetch so
    // iOS Safari & Android Chrome NEVER suspend the background tab while OpenAI synthesizes!
    if (this.nativeMobileAudioMode) {
      this.engageMobileDeckKeepalive(token);
    }

    try {
      const body = await this.fetchChancellorTtsWithRetry(payload);
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (body?.stationOffline) {
        this.applyConfig({ ...this.config, stationEnabled: false });
        return;
      }

      const nowIso = new Date().toISOString();
      if (body?.script) {
        this.chancellorScript = body.script;
      }

      this.ttsMetrics = {
        ...this.ttsMetrics,
        announcementsGenerated: this.ttsMetrics.announcementsGenerated + 1,
        lastGeneratedText: (this.chancellorScript || '').slice(0, 220),
        lastGeneratedAt: nowIso,
        lastModelUsed: body?.modelUsed || null,
        lastError: body?.ttsError || null,
        serviceStatus: body?.audioUrl
          ? 'ready'
          : body?.ttsEnabled === false
            ? 'disabled'
            : 'fallback',
        djStatus: 'speaking',
      };
      this.updateAnnouncementMediaSession(this.chancellorSegmentLabel);
      this.emit();

      const playback = await this.withMobileVoiceDeck((mobileEl) =>
        playChancellorAudioOrFallback({
          audioUrl: body?.audioUrl || null,
          script: this.chancellorScript || body?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
          nearEndLeadSec: options?.nearEndLeadSec,
          onNearEnd: options?.onNearEnd,
          onEndedSync: options?.onEndedSync,
          primaryAudioElement: mobileEl,
          skipInitialPause: Boolean(mobileEl),
          skipClientMastering: Boolean(mobileEl),
          fallbackAudioElement: this.getUnlockedVoiceFallbackAudio(),
        })
      );

      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (playback.played) {
        this.ttsMetrics = {
          ...this.ttsMetrics,
          announcementsPlayed: this.ttsMetrics.announcementsPlayed + 1,
          lastSuccessAt: new Date().toISOString(),
          serviceStatus: playback.mode === 'openai-tts' ? 'ready' : 'fallback',
        };
      } else {
        this.ttsMetrics = {
          ...this.ttsMetrics,
          announcementFailures: this.ttsMetrics.announcementFailures + 1,
          lastError: body?.ttsError || playback.error || 'OpenAI Studio Voice unavailable',
          serviceStatus: body?.openaiConfigured === false ? 'error' : 'fallback',
        };
        // ZERO quiet delay — immediately hand right off to music if TTS is unavailable!
      }

      this.postHealthTelemetry({
        kind: 'tts-metric',
        stationId: this.activeStationId,
        ttsMetrics: this.ttsMetrics,
      });
    } catch (err: any) {
      this.ttsMetrics = {
        ...this.ttsMetrics,
        announcementFailures: this.ttsMetrics.announcementFailures + 1,
        lastError: err?.message || 'TTS request failed',
        serviceStatus: 'error',
      };
      if (
        this.sessionToken === token &&
        this.listenerPowerOn &&
        this.chancellorScript &&
        this.config.allowBrowserVoiceFallback
      ) {
        await playChancellorAudioOrFallback({
          audioUrl: null,
          script: this.chancellorScript,
          volume: this.volume,
          isMuted: this.isMuted,
          speed: this.config.chancellorVoiceSpeed,
          allowBrowserFallback: true,
        });
      }
    } finally {
      if (this.sessionToken === token) {
        this.chancellorSpeaking = false;
        this.syncTtsConfigMetrics();
        this.emit();
      }
    }
  }

  private stopAllAudioElements(releaseSources = false): void {
    stopChancellorVoice();
    this.voiceUsingActiveDeck = false;
    if (this.decks) {
      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        d.audio.onended = null;
        d.audio.onerror = null;
        d.audio.ontimeupdate = null;
        d.audio.oncanplay = null;
        d.audio.loop = false;
        d.audio.pause();
        if (releaseSources) {
          d.audio.removeAttribute('src');
          d.loadedUrl = '';
          try {
            d.audio.load();
          } catch { }
          d.track = null;
        }
      }
    }
  }

  private updateAnnouncementMediaSession(title: string): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const stationDef = getRadioStationDefinition(this.activeStationId);
      const absArt = `${window.location.origin}/images/radio/chancellor_radio_station_art.jpg?v=4`;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: title || 'DJ Chancellor — Live On Air',
        artist: `DJ ${OFFICIAL_RADIO_IDENTITY.hostName} · ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}`,
        album: stationDef.name,
        artwork: [
          { src: absArt, sizes: '96x96' },
          { src: absArt, sizes: '192x192' },
          { src: absArt, sizes: '512x512' },
        ],
      });
      navigator.mediaSession.playbackState = 'playing';
    } catch { }
  }

  private updateMediaSession(track: EligibleRadioTrack): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const stationDef = getRadioStationDefinition(this.activeStationId);
      const absCover = track.coverUrl.startsWith('http')
        ? track.coverUrl
        : `${window.location.origin}${track.coverUrl.startsWith('/') ? '' : '/'}${track.coverUrl}`;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} · ${stationDef.shortName}`,
        artwork: [
          { src: absCover, sizes: '96x96' },
          { src: absCover, sizes: '192x192' },
          { src: absCover, sizes: '512x512' },
        ],
      });
      navigator.mediaSession.playbackState = 'playing';
      navigator.mediaSession.setActionHandler('play', () => {
        if (this.phase === 'paused' || this.phase === 'off' || this.phase === 'standby') {
          this.togglePause();
        }
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if (this.phase !== 'paused' && this.phase !== 'off' && this.phase !== 'offline') {
          this.togglePause();
        }
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        void this.skipTrack();
      });
      navigator.mediaSession.setActionHandler('seekbackward', null);
      navigator.mediaSession.setActionHandler('seekforward', null);
    } catch { }
  }

  private readSpectrum(): number[] {
    // Save mobile battery/CPU when screen is off or hidden
    if (typeof document !== 'undefined' && document.hidden) {
      return ZERO_SPECTRUM;
    }
    if (
      !this.webAudioActive ||
      !this.analyser ||
      !this.freqBins ||
      (this.phase !== 'playing' && this.phase !== 'crossfading')
    ) {
      if (this.chancellorSpeaking) {
        const t = Date.now() / 150;
        return Array.from({ length: 24 }, (_, i) =>
          Math.max(0.14, Math.min(0.9, 0.38 + Math.sin(t + i * 0.55) * 0.28 + Math.cos(t * 1.4 - i * 0.3) * 0.18))
        );
      }
      if (this.nativeMobileAudioMode && (this.phase === 'playing' || this.phase === 'crossfading')) {
        // Smooth live musical motion on iOS/Android native audio mode (zero AudioContext hijacking!)
        const t = Date.now() / 190;
        return Array.from({ length: 24 }, (_, i) => {
          const bassLift = i < 6 ? 0.18 : i < 14 ? 0.1 : 0.04;
          return Math.max(
            0.14,
            Math.min(0.92, 0.26 + bassLift + Math.sin(t * 1.1 + i * 0.48) * 0.24 + Math.cos(t * 1.8 - i * 0.35) * 0.16)
          );
        });
      }
      return ZERO_SPECTRUM;
    }
    try {
      this.analyser.getByteFrequencyData(this.freqBins);
      const out: number[] = [];
      const stride = Math.max(1, Math.floor(this.freqBins.length / 24));
      for (let i = 0; i < 24; i++) {
        const val = this.freqBins[Math.min(this.freqBins.length - 1, i * stride)] || 0;
        out.push(Math.round((val / 255) * 100) / 100);
      }
      return out;
    } catch {
      return ZERO_SPECTRUM;
    }
  }

  public getSnapshot(): ChancellorBroadcastSnapshot {
    const activeDeck = this.decks?.[this.activeDeckId];
    const currentTime = activeDeck?.audio ? activeDeck.audio.currentTime || 0 : 0;
    const rawDur = activeDeck?.audio?.duration;
    const duration =
      Number.isFinite(rawDur) && (rawDur || 0) > 0
        ? Number(rawDur)
        : this.currentTrack?.duration || 0;

    return {
      phase: this.phase,
      listenerPowerOn: this.listenerPowerOn,
      stationOnline: this.config.stationEnabled,
      stationOfflineMessage: this.config.stationOfflineMessage,
      activeStationId: this.activeStationId,
      activeStation: getRadioStationDefinition(this.activeStationId),
      stationPoolCounts: { ...this.stationPoolCounts },
      pendingStationNotice: this.pendingStationNotice,
      isLive:
        this.listenerPowerOn &&
        (this.phase === 'welcome' ||
          this.phase === 'dj-intro' ||
          this.phase === 'playing' ||
          this.phase === 'crossfading' ||
          this.phase === 'reconnecting' ||
          this.phase === 'commercial-break' ||
          (this.phase === 'guest-gate' && this.chancellorSpeaking)),
      isMuted: this.isMuted,
      volume: this.volume,
      currentTrack: this.currentTrack,
      nextTrack: this.upNext[0] || null,
      upNext: this.upNext.slice(0, 6),
      recentlyPlayed: this.recentlyPlayed.slice(0, 10),
      eligibleCount: this.eligiblePool.length,
      currentTime,
      duration,
      completedSongsSinceBreak: this.completedSongsSinceBreak,
      totalSongsPlayed: this.totalSongsPlayed,
      totalCommercialBreaks: this.totalCommercialBreaks,
      chancellorSpeaking: this.chancellorSpeaking,
      chancellorScript: this.chancellorScript,
      chancellorSegmentLabel: this.chancellorSegmentLabel,
      activeCommercialTitle: this.activeCommercialTitle,
      weatherReport: this.weatherReport,
      entertainmentReport: this.entertainmentReport,
      broadcastLog: this.broadcastLog,
      ttsMetrics: { ...this.ttsMetrics },
      suppressedTrackIds: Array.from(this.getActiveSuppressedSet()),
      recentRecoveryEvents: this.recentRecoveryEvents.slice(0, 12),
      spectrum: this.readSpectrum(),
      statusNotice: this.statusNotice,
      error: this.errorMessage,
      guestPreview: (() => {
        const g = getSharedRadioPreviewState();
        const isGuest = !this.listenerAuthenticated;
        return {
          isGuest,
          songsCompleted: isGuest ? g.songsCompleted : 0,
          songsRemaining: isGuest ? g.songsRemaining : MAX_GUEST_RADIO_SONGS,
          maxSongs: MAX_GUEST_RADIO_SONGS,
          limitReached: isGuest && g.limitReached,
        };
      })(),
    };
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch { }
    });
  }
}

let singletonEngine: ChancellorBroadcastEngine | null = null;

export function getChancellorBroadcastEngine(): ChancellorBroadcastEngine {
  if (!singletonEngine) {
    singletonEngine = new ChancellorBroadcastEngine();
  }
  return singletonEngine;
}
