'use client';

/**
 * ChanceTEK One AI Internet Radio — Chancellor Broadcast Engine
 *
 * Autonomous dual-deck Web Audio radio broadcast engine featuring:
 * - Selectable Neo Soul / R&B Decade Stations (All Eras, 70s–80s, 90s–2000s) with isolated queues & histories
 * - Dedicated Listener ON/OFF Power Controls + Global Admin Station Availability enforcement
 * - Integrated Chancellor TTS announcements (Station Welcome, Dynamic Song Intros, Station IDs, Commercials, Recovery)
 * - Automatic Playback Failure Detection (load/decode error, play failure, prolonged stall, premature termination)
 *   with controlled retry, temporary suppression, zero commercial counter corruption, and silent/TTS recovery
 * - Equal-power dual-deck crossfading & broadcast loudness normalization
 * - Exact Every-3-Songs automated Commercial Break scheduler (SONG 1 -> 2 -> 3 -> BREAK)
 * - Verified live Weather & Entertainment segments (strictly zero fabrication)
 */

import {
  AiRadioConfig,
  BroadcastLogEntry,
  BroadcastPhase,
  ChancellorBroadcastSnapshot,
  DEFAULT_AI_RADIO_CONFIG,
  EligibleRadioTrack,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  PlaybackRecoveryEvent,
  RadioStationId,
  TtsMetricsSnapshot,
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
import {
  pauseChancellorVoice,
  playChancellorAudioOrFallback,
  resumeChancellorVoice,
  setChancellorVoiceVolume,
  stopChancellorVoice,
  unlockChancellorAudioInGesture,
} from './chancellorVoicePlayer';

const LISTENER_PREFS_KEY = 'chancetek_ai_radio_listener_prefs_v1';
const ZERO_SPECTRUM = new Array<number>(24).fill(0);
const STALL_FAILURE_MS = 9_500;
const BUFFER_NOTICE_MS = 3_000;
const TTS_FETCH_TIMEOUT_MS = 12_000;
const RECOVERY_TTS_COOLDOWN_MS = 180_000; // At most 1 recovery announcement per 3 minutes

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
  gainNode: GainNode | null;
  track: EligibleRadioTrack | null;
  gainValue: number;
}

type SnapshotListener = (snap: ChancellorBroadcastSnapshot) => void;

class ChancellorBroadcastEngine {
  private config: AiRadioConfig = { ...DEFAULT_AI_RADIO_CONFIG };
  private listenerPrefs: ListenerRadioPrefs = {
    location: '',
    weatherEnabled: true,
    entertainmentEnabled: true,
    stationId: 'all-eras',
  };

  // Independent per-station rotation histories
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

  // Power & Broadcast State (defaults to OFF — never auto-restarts on reload)
  private listenerPowerOn = false;
  private phase: BroadcastPhase = 'off';
  private volume = 0.85;
  private isMuted = false;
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

  // Real-Time Stall & Progress Watchdog
  private lastObservedCurrentTime = -1;
  private lastProgressChangeMs = 0;
  private trackPlayStartedMs = 0;

  // Dual-Deck Audio & Web Audio Broadcast Graph
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private webAudioActive = false;

  private decks: Record<'A' | 'B', MusicDeck> | null = null;
  private activeDeckId: 'A' | 'B' = 'A';

  // Session & Concurrency Guards (prevents duplicate breaks & stale audio overlap)
  private sessionToken = 0;
  private trackCompletionLocked = false;
  private crossfadeInProgress = false;
  private recoveryInProgress = false;
  private consecutiveErrors = 0;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private externalPauseHook: (() => void) | null = null;
  private listeners = new Set<SnapshotListener>();
  private catalogUnsub: (() => void) | null = null;
  private booted = false;

  public registerExternalPauseHook(fn: () => void): void {
    this.externalPauseHook = fn;
  }

  public init(): void {
    if (this.booted || typeof window === 'undefined') return;
    this.booted = true;

    this.historyByStation = {
      'all-eras': loadStationRotationHistory('all-eras'),
      '70s-80s': loadStationRotationHistory('70s-80s'),
      '90s-2000s': loadStationRotationHistory('90s-2000s'),
    };
    this.loadListenerPrefs();
    this.activeStationId = this.listenerPrefs.stationId || 'all-eras';
    this.createAudioElements();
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

    // Respect Global Administrator Station Offline Control immediately without destroying history/queues
    if (!next.stationEnabled) {
      if (wasEnabled || this.listenerPowerOn || this.phase !== 'offline') {
        this.sessionToken++;
        this.stopTickLoop();
        this.stopAllAudioElements();
        this.listenerPowerOn = false;
        this.chancellorSpeaking = false;
        this.activeCommercialTitle = null;
        this.crossfadeInProgress = false;
        this.trackCompletionLocked = false;
        this.phase = 'offline';
        this.errorMessage = next.stationOfflineMessage || OFFICIAL_RADIO_IDENTITY.defaultOfflineMessage;
      }
    } else if (this.phase === 'offline') {
      this.phase = 'off';
      this.errorMessage = null;
    }

    // Do NOT interrupt a currently playing song when voice/config changes — apply at next transition!
    this.refreshEligibleCatalog();
    this.emit();
  }

  public selectStation(stationId: RadioStationId): void {
    const stationDef = getRadioStationDefinition(stationId);
    if (this.activeStationId === stationDef.id) return;

    this.activeStationId = stationDef.id;
    this.listenerPrefs = { ...this.listenerPrefs, stationId: stationDef.id };
    this.saveListenerPrefs();

    // Clear previous station's queue immediately so old-station tracks NEVER enter the new queue
    this.upNext = [];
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
      // Do NOT interrupt the currently playing song — queue the new station seamlessly for the next track!
      this.pendingStationNotice = `Switched to ${stationDef.name}. Current song will finish smoothly before transitioning.`;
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

    await Promise.all(jobs);
    this.emit();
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

    // Keep idle welcome display synchronized with actual upcoming track (never static example song)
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

    const makeDeck = (id: 'A' | 'B'): MusicDeck => {
      const audio = new Audio();
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      (audio as any).playsInline = true;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      return {
        id,
        audio,
        sourceNode: null,
        gainNode: null,
        track: null,
        gainValue: id === 'A' ? 1 : 0,
      };
    };

    this.decks = {
      A: makeDeck('A'),
      B: makeDeck('B'),
    };
  }

  private ensureWebAudioGraph(): boolean {
    if (typeof window === 'undefined' || !this.decks) return false;
    if (this.audioCtx && this.webAudioActive) {
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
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

      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : this.volume;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.8;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);

      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        d.sourceNode = this.audioCtx.createMediaElementSource(d.audio);
        d.gainNode = this.audioCtx.createGain();
        d.gainNode.gain.value = id === this.activeDeckId ? 1 : 0;
        d.sourceNode.connect(d.gainNode);
        d.gainNode.connect(this.compressor);
      }

      this.webAudioActive = true;
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      return true;
    } catch {
      this.webAudioActive = false;
      return false;
    }
  }

  private setDeckGain(deck: MusicDeck, value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    deck.gainValue = clamped;
    if (this.webAudioActive && deck.gainNode && this.audioCtx) {
      deck.gainNode.gain.setTargetAtTime(clamped, this.audioCtx.currentTime, 0.03);
      deck.audio.volume = 1;
    } else {
      deck.audio.volume = this.isMuted ? 0 : clamped * this.volume;
    }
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
    // Route cross-origin Firebase Storage / GCS URLs through ChanceTEK One's same-origin
    // CORS-safe streaming proxy (/api/djchancemix/stream) so Web Audio DSP & crossfade never fail CORS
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
    }).catch(() => {});
  }

  // ── Public Listener Power Controls (ON / OFF) & Broadcast Transport ────────

  public async turnOn(): Promise<void> {
    // Synchronously unlock Chancellor voice audio inside the user click gesture before any awaits
    unlockChancellorAudioInGesture();
    this.init();
    this.errorMessage = null;
    this.statusNotice = null;
    this.pendingStationNotice = null;

    // Check Global Administrator Station Availability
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

    this.externalPauseHook?.();
    this.ensureWebAudioGraph();

    const token = ++this.sessionToken;
    this.stopAllAudioElements();
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.recoveryInProgress = false;
    this.consecutiveErrors = 0;
    this.completedSongsSinceBreak = 0;
    this.currentTrackRetries.clear();
    this.lastAnnouncedTrackId = null;

    // Fresh randomized rotation strictly for the selected station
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

    if (this.config.welcomeEnabled && this.config.ttsEnabled) {
      this.phase = 'welcome';
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = `Chancellor — Station Welcome (${stationDef.shortName})`;
      this.lastAnnouncedTrackId = openingTrack.id;
      this.emit();

      await this.speakChancellorSegment(token, {
        segmentType: 'station-welcome',
        stationId: this.activeStationId,
        upcomingTrack: {
          title: openingTrack.title,
          artistName: openingTrack.artistName,
          albumTitle: openingTrack.albumTitle,
          genre: openingTrack.subgenre,
        },
      });
    } else {
      this.emit();
    }

    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
    await this.playTrackOnActiveDeck(openingTrack, token, false);
  }

  public turnOff(): void {
    this.sessionToken++;
    this.listenerPowerOn = false;
    this.stopTickLoop();
    this.stopAllAudioElements(true);
    this.phase = this.config.stationEnabled ? 'off' : 'offline';
    this.chancellorSpeaking = false;
    this.chancellorSegmentLabel = 'OFF AIR';
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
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

  /** Backward-compatible aliases */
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
        void this.audioCtx.resume().catch(() => {});
      }
      if (this.chancellorSpeaking) {
        this.phase = this.activeCommercialTitle ? 'commercial-break' : 'dj-intro';
        resumeChancellorVoice();
      } else if (activeDeck && activeDeck.track) {
        this.phase = 'playing';
        this.lastProgressChangeMs = Date.now();
        void activeDeck.audio.play().catch(() => {});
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
    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
    this.pendingStationNotice = null;
    this.statusNotice = null;

    const next = this.popNextTrack(this.currentTrack?.id);
    if (!next) {
      this.turnOff();
      return;
    }

    // Skipped tracks NEVER count as completed songs toward the 3-song commercial counter!
    await this.playTrackOnActiveDeck(next, token, false);
  }

  public async triggerManualCommercialBreakPreview(): Promise<void> {
    if (!this.listenerPowerOn || !this.config.stationEnabled || !this.decks) return;
    unlockChancellorAudioInGesture();
    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;
    this.recoveryInProgress = false;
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
    const effective = this.isMuted ? 0 : this.volume;
    if (this.webAudioActive && this.masterGain && this.audioCtx) {
      this.masterGain.gain.setTargetAtTime(effective, this.audioCtx.currentTime, 0.02);
    } else if (this.decks) {
      this.decks.A.audio.volume = this.decks.A.gainValue * effective;
      this.decks.B.audio.volume = this.decks.B.gainValue * effective;
    }
    setChancellorVoiceVolume(this.volume, this.isMuted);
  }

  // ── Core Broadcast Playback, Stall Detection & Equal-Power Crossfade ───────

  private attachDeckLifecycleListeners(
    deck: MusicDeck,
    track: EligibleRadioTrack,
    token: number
  ): void {
    deck.audio.onended = () => {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      const cur = deck.audio.currentTime || 0;
      const dur = Number.isFinite(deck.audio.duration) ? deck.audio.duration : 0;
      const expected = track.duration || 0;

      // Detect invalid duration or unexpected premature stream termination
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

  private async playTrackOnActiveDeck(
    track: EligibleRadioTrack,
    token: number,
    fadeIn: boolean
  ): Promise<void> {
    if (!this.decks || this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) {
      return;
    }

    const deck = this.decks[this.activeDeckId];
    const other = this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];

    other.audio.onended = null;
    other.audio.onerror = null;
    other.audio.pause();
    this.setDeckGain(other, 0);

    this.currentTrack = track;
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.recoveryInProgress = false;
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.pendingStationNotice = null;
    this.statusNotice = null;
    this.phase = 'playing';
    this.errorMessage = null;
    this.lastObservedCurrentTime = -1;
    this.lastProgressChangeMs = Date.now();
    this.trackPlayStartedMs = Date.now();

    this.recordTrackHistory(track);
    this.appendLog(
      'song',
      `${track.title} — ${track.artistName}`,
      `${track.subgenre}${track.releaseYear ? ` (${track.releaseYear})` : ''} · ${track.bpm} BPM`
    );
    this.updateMediaSession(track);
    this.emit();

    try {
      const playableUrl = await this.resolvePlayableTrackUrl(track);
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (!playableUrl || playableUrl.trim().length === 0) {
        await this.handlePlaybackFailure(track, token, 'Empty or missing media URL.');
        return;
      }

      deck.track = track;
      deck.audio.onended = null;
      deck.audio.onerror = null;
      deck.audio.src = playableUrl;
      deck.audio.load();
      this.setDeckGain(deck, fadeIn ? 0.05 : 1);

      this.attachDeckLifecycleListeners(deck, track, token);

      await deck.audio.play();
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      this.consecutiveErrors = 0;
      this.currentTrackRetries.delete(track.id);
      this.lastProgressChangeMs = Date.now();

      if (fadeIn) {
        this.animateFadeIn(deck, 1.4, token);
      } else {
        this.setDeckGain(deck, 1);
      }

      this.startTickLoop();
      this.emit();
    } catch (err: any) {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;
      const reason = err?.message || 'Track failed to start playback';
      await this.handlePlaybackFailure(track, token, reason);
    }
  }

  private animateFadeIn(deck: MusicDeck, durationSec: number, token: number): void {
    const startMs = Date.now();
    const totalMs = Math.max(250, durationSec * 1000);
    const step = () => {
      if (this.sessionToken !== token || !this.listenerPowerOn) return;
      const p = Math.min(1, (Date.now() - startMs) / totalMs);
      this.setDeckGain(deck, Math.sin(p * Math.PI * 0.5));
      if (p < 1) requestAnimationFrame(step);
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(step);
    } else {
      this.setDeckGain(deck, 1);
    }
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

    // Immediately detach & release the failing deck so Chrome/Safari cannot re-trigger
    // duplicate error events or repeated network requests while recovery runs
    if (this.decks) {
      const activeDeck = this.decks[this.activeDeckId];
      activeDeck.audio.onended = null;
      activeDeck.audio.onerror = null;
      try {
        activeDeck.audio.pause();
        activeDeck.audio.removeAttribute('src');
        activeDeck.audio.load();
      } catch { }
    }

    const retriesSoFar = this.currentTrackRetries.get(failedTrack.id) || 0;

    // Step 1: Controlled single retry on transient network/decode hiccup
    if (retriesSoFar < 1) {
      this.currentTrackRetries.set(failedTrack.id, retriesSoFar + 1);
      this.phase = 'reconnecting';
      this.statusNotice = `Reconnecting stream for "${failedTrack.title}" (retry 1/1)...`;
      this.emit();

      await new Promise<void>((resolve) => setTimeout(resolve, 750));
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      this.recoveryInProgress = false;
      await this.playTrackOnActiveDeck(failedTrack, token, false);
      return;
    }

    // Step 2: Genuine track failure — mark skipped (NEVER increments commercial counter!) & suppress temporarily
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

    // Ensure failed track is purged from active Up Next queue
    this.upNext = this.upNext.filter((t) => t.id !== failedTrack.id);
    this.refreshEligibleCatalog();

    // Prevent infinite skip loops if 5 consecutive different tracks fail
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

    // Step 3: Select next eligible track strictly from the current station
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

    // Optional calm Chancellor recovery announcement (rate-limited, never spammed, silent if TTS unavailable)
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
    if (!this.decks || !this.listenerPowerOn || (this.phase !== 'playing' && this.phase !== 'crossfading')) {
      return;
    }
    const deck = this.decks[this.activeDeckId];
    if (!deck.track || deck.audio.paused) return;

    const now = Date.now();
    const cur = deck.audio.currentTime || 0;

    // Real progress & buffering vs. genuine stall detector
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

    const breakWillFollowThisSong = shouldTriggerCommercialBreak(
      this.completedSongsSinceBreak + 1,
      this.config
    );

    const xfadeSec = Math.max(0, Math.min(10, this.config.crossfadeSeconds || 0));

    if (
      !breakWillFollowThisSong &&
      !this.crossfadeInProgress &&
      !this.trackCompletionLocked &&
      !this.recoveryInProgress &&
      xfadeSec >= 1.5 &&
      dur > xfadeSec + 10 &&
      remaining <= xfadeSec &&
      remaining > 0.4
    ) {
      void this.beginCrossfadeToNextSong(this.sessionToken, xfadeSec);
    }

    this.emit();
  }

  private async beginCrossfadeToNextSong(token: number, xfadeSec: number): Promise<void> {
    if (!this.decks || this.crossfadeInProgress || this.sessionToken !== token || !this.listenerPowerOn) {
      return;
    }
    const nextTrack = this.popNextTrack(this.currentTrack?.id);
    if (!nextTrack) return;

    this.crossfadeInProgress = true;
    this.trackCompletionLocked = true;
    this.phase = 'crossfading';

    const outDeckId = this.activeDeckId;
    const inDeckId: 'A' | 'B' = outDeckId === 'A' ? 'B' : 'A';
    const outDeck = this.decks[outDeckId];
    const inDeck = this.decks[inDeckId];
    const completedTrack = outDeck.track;

    try {
      const nextUrl = await this.resolvePlayableTrackUrl(nextTrack);
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      inDeck.track = nextTrack;
      inDeck.audio.onended = null;
      inDeck.audio.onerror = null;
      inDeck.audio.src = nextUrl;
      inDeck.audio.load();
      this.setDeckGain(inDeck, 0.01);

      await inDeck.audio.play();
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      // Outgoing track genuinely completed -> increment commercial counter & record health success!
      this.completedSongsSinceBreak += 1;
      this.totalSongsPlayed += 1;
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

      const startMs = Date.now();
      const totalMs = Math.max(1200, xfadeSec * 1000);

      await new Promise<void>((resolve) => {
        const tickFade = () => {
          if (this.sessionToken !== token || !this.listenerPowerOn) {
            resolve();
            return;
          }
          const p = Math.min(1, (Date.now() - startMs) / totalMs);
          this.setDeckGain(outDeck, Math.cos(p * Math.PI * 0.5));
          this.setDeckGain(inDeck, Math.sin(p * Math.PI * 0.5));
          if (p >= 1) {
            resolve();
          } else {
            setTimeout(tickFade, 40);
          }
        };
        tickFade();
      });

      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      outDeck.audio.onended = null;
      outDeck.audio.onerror = null;
      outDeck.audio.pause();
      this.setDeckGain(outDeck, 0);
      this.setDeckGain(inDeck, 1);

      this.activeDeckId = inDeckId;
      this.currentTrack = nextTrack;
      this.phase = 'playing';
      this.pendingStationNotice = null;
      this.statusNotice = null;
      this.crossfadeInProgress = false;
      this.trackCompletionLocked = false;
      this.lastObservedCurrentTime = -1;
      this.lastProgressChangeMs = Date.now();
      this.recordTrackHistory(nextTrack);
      this.appendLog(
        'song',
        `${nextTrack.title} — ${nextTrack.artistName}`,
        `Smooth ${xfadeSec}s crossfade · ${nextTrack.subgenre}${nextTrack.releaseYear ? ` (${nextTrack.releaseYear})` : ''} · ${nextTrack.bpm} BPM`
      );
      this.updateMediaSession(nextTrack);
      this.attachDeckLifecycleListeners(inDeck, nextTrack, token);
      this.emit();
    } catch {
      this.crossfadeInProgress = false;
      this.trackCompletionLocked = false;
      if (this.sessionToken === token && this.listenerPowerOn) {
        await this.playTrackOnActiveDeck(nextTrack, token, true);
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

    // CORE REQUIREMENT: Commercial break fires strictly after N completed songs (default: 3)
    if (shouldTriggerCommercialBreak(this.completedSongsSinceBreak, this.config)) {
      await this.runCommercialBreak(token);
      return;
    }

    const nextTrack = this.popNextTrack(finishedTrack?.id);
    if (!nextTrack) {
      this.turnOff();
      return;
    }

    // Selective Chancellor dynamic song intro (never speaks over music, never duplicates intro for same track)
    const shouldVoiceIntro =
      this.config.ttsEnabled &&
      this.lastAnnouncedTrackId !== nextTrack.id &&
      (this.config.djIntroFrequency === 'every-song' ||
        (this.config.djIntroFrequency === 'selective' && this.completedSongsSinceBreak === 2));

    if (shouldVoiceIntro) {
      this.phase = 'dj-intro';
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = 'Chancellor — Live DJ Song Introduction';
      this.lastAnnouncedTrackId = nextTrack.id;
      this.emit();

      await this.speakChancellorSegment(token, {
        segmentType: 'song-intro',
        stationId: this.activeStationId,
        previousTrack: finishedTrack
          ? { title: finishedTrack.title, artistName: finishedTrack.artistName }
          : undefined,
        upcomingTrack: {
          title: nextTrack.title,
          artistName: nextTrack.artistName,
          albumTitle: nextTrack.albumTitle,
          genre: nextTrack.subgenre,
        },
      });
    }

    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;
    await this.playTrackOnActiveDeck(nextTrack, token, true);
  }

  // ── Automated Commercial Break (Station ID + Weather + Entertainment) ──────

  private async runCommercialBreak(token: number): Promise<void> {
    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;

    this.stopAllAudioElements();
    this.phase = 'commercial-break';
    this.chancellorSpeaking = true;
    this.totalCommercialBreaks += 1;
    this.completedSongsSinceBreak = 0;

    this.postHealthTelemetry({ kind: 'break-aired', stationId: this.activeStationId });

    const history = this.getActiveHistory();
    const spot = pickNextApprovedCommercial(
      this.config.commercials,
      history.recentCommercialIds
    );
    if (spot) {
      history.recentCommercialIds = [
        spot.id,
        ...history.recentCommercialIds.filter((id) => id !== spot.id),
      ].slice(0, 12);
      this.saveActiveHistory();
    }

    this.activeCommercialTitle = spot?.title || 'ChanceTEK One AI Internet Radio Station ID';
    this.chancellorSegmentLabel = `Commercial Break · ${this.activeCommercialTitle}`;

    const includeWeather =
      this.config.weatherEnabled && this.listenerPrefs.weatherEnabled && Boolean(this.weatherReport?.available);

    let entertainmentItem = null;
    if (
      this.config.entertainmentEnabled &&
      this.listenerPrefs.entertainmentEnabled &&
      this.entertainmentReport?.available &&
      this.entertainmentReport.items.length > 0
    ) {
      this.lastEntertainmentIdx =
        (this.lastEntertainmentIdx + 1) % this.entertainmentReport.items.length;
      entertainmentItem = this.entertainmentReport.items[this.lastEntertainmentIdx];
    }

    const upcomingTrack = this.popNextTrack(this.currentTrack?.id);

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

    this.emit();

    if (spot?.audioUrl) {
      if (this.config.ttsEnabled) {
        await this.speakChancellorSegment(token, {
          segmentType: 'commercial-break',
          stationId: this.activeStationId,
          commercialIntroOnly: true,
        });
      }
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      await playChancellorAudioOrFallback({
        audioUrl: spot.audioUrl,
        script: spot.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
        volume: this.volume,
        isMuted: this.isMuted,
        speed: this.config.chancellorVoiceSpeed,
        allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
      });
      if (this.sessionToken !== token || !this.listenerPowerOn) return;

      if (this.config.ttsEnabled && (includeWeather || entertainmentItem)) {
        await this.speakChancellorSegment(token, {
          segmentType: 'commercial-break',
          stationId: this.activeStationId,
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
        });
      }
    } else if (this.config.ttsEnabled) {
      await this.speakChancellorSegment(token, {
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
      });
    } else {
      // TTS disabled by admin — brief clean station break display before resuming music
      await new Promise<void>((resolve) => setTimeout(resolve, 1_400));
    }

    if (this.sessionToken !== token || !this.listenerPowerOn || !this.config.stationEnabled) return;

    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;

    if (upcomingTrack) {
      await this.playTrackOnActiveDeck(upcomingTrack, token, true);
    } else {
      this.turnOff();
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
    payload: Record<string, any>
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

      // Count real live broadcast announcements generated (never inflated by admin previews)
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
      this.emit();

      const playback = await playChancellorAudioOrFallback({
        audioUrl: body?.audioUrl || null,
        script: this.chancellorScript || body?.script || OFFICIAL_RADIO_IDENTITY.primaryBranding,
        volume: this.volume,
        isMuted: this.isMuted,
        speed: this.config.chancellorVoiceSpeed,
        allowBrowserFallback: Boolean(this.config.allowBrowserVoiceFallback),
      });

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
        // Brief readable display pause without robotic voice, then smoothly continue music
        await new Promise<void>((resolve) => setTimeout(resolve, 1_800));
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
      // Never block or halt music playback when TTS errors!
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
    if (this.decks) {
      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        d.audio.onended = null;
        d.audio.onerror = null;
        d.audio.pause();
        if (releaseSources) {
          d.audio.removeAttribute('src');
          try {
            d.audio.load();
          } catch { }
          d.track = null;
        }
      }
    }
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
        if (this.phase === 'playing') this.togglePause();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        void this.skipTrack();
      });
      navigator.mediaSession.setActionHandler('seekbackward', null);
      navigator.mediaSession.setActionHandler('seekforward', null);
    } catch { }
  }

  private readSpectrum(): number[] {
    if (
      !this.webAudioActive ||
      !this.analyser ||
      !this.freqBins ||
      (this.phase !== 'playing' && this.phase !== 'crossfading')
    ) {
      if (this.chancellorSpeaking) {
        const t = Date.now() / 160;
        return Array.from({ length: 24 }, (_, i) =>
          Math.max(0.12, Math.min(0.88, 0.35 + Math.sin(t + i * 0.55) * 0.28 + Math.cos(t * 1.4 - i * 0.3) * 0.18))
        );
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
          this.phase === 'commercial-break'),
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
