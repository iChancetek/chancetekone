'use client';

/**
 * ChanceTEK One AI Internet Radio — Chancellor Broadcast Engine
 *
 * Autonomous dual-deck Web Audio radio broadcast engine featuring:
 * - Direct discovery from existing ChanceTEK One MusicCatalogService (Neo Soul / R&B)
 * - Equal-power dual-deck crossfading & broadcast loudness normalization (-1 dBTP safe)
 * - Exact Every-3-Songs automated Commercial Break scheduler (SONG 1 -> 2 -> 3 -> BREAK -> 4 -> 5 -> 6 -> BREAK)
 * - Chancellor signature voice announcements via /api/ai-radio/chancellor
 * - Verified live Weather & Entertainment segments (strictly zero fabrication)
 * - Lock-screen MediaSession & screen-off playback resilience
 */

import {
  AiRadioConfig,
  BroadcastLogEntry,
  BroadcastPhase,
  ChancellorBroadcastSnapshot,
  DEFAULT_AI_RADIO_CONFIG,
  EligibleRadioTrack,
  OFFICIAL_RADIO_IDENTITY,
  VerifiedEntertainmentReport,
  VerifiedWeatherReport,
} from '@/types/aiRadio';
import { MusicCatalogService } from '@/lib/music/MusicCatalogService';
import { AudioStorageService } from '@/lib/audio/AudioStorageService';
import { getAuthenticAudioUrl } from '@/lib/music/authenticAudioMap';
import {
  buildChancellorQueue,
  discoverEligibleNeoSoulRnbTracks,
  loadRadioRotationHistory,
  pickNextApprovedCommercial,
  RadioRotationHistory,
  saveRadioRotationHistory,
  shouldTriggerCommercialBreak,
} from './chancellorCatalogIntelligence';

const LISTENER_PREFS_KEY = 'chancetek_ai_radio_listener_prefs_v1';
const ZERO_SPECTRUM = new Array<number>(24).fill(0);

export interface ListenerRadioPrefs {
  location: string;
  weatherEnabled: boolean;
  entertainmentEnabled: boolean;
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
  };
  private history: RadioRotationHistory = {
    recentTrackIds: [],
    recentArtists: [],
    recentCommercialIds: [],
  };

  private eligiblePool: EligibleRadioTrack[] = [];
  private upNext: EligibleRadioTrack[] = [];
  private recentlyPlayed: EligibleRadioTrack[] = [];
  private currentTrack: EligibleRadioTrack | null = null;
  private broadcastLog: BroadcastLogEntry[] = [];

  private phase: BroadcastPhase = 'standby';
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
  private errorMessage: string | null = null;

  // Dual-Deck Audio & Web Audio Broadcast Graph
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private webAudioActive = false;

  private decks: Record<'A' | 'B', MusicDeck> | null = null;
  private activeDeckId: 'A' | 'B' = 'A';
  private djAudio: HTMLAudioElement | null = null;
  private commercialAudio: HTMLAudioElement | null = null;

  // Session & Concurrency Guards (prevents duplicate breaks & stale audio overlap)
  private sessionToken = 0;
  private trackCompletionLocked = false;
  private crossfadeInProgress = false;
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
    this.history = loadRadioRotationHistory();
    this.loadListenerPrefs();
    this.createAudioElements();
    this.refreshEligibleCatalog();

    this.catalogUnsub = MusicCatalogService.subscribe(() => {
      this.refreshEligibleCatalog();
    });

    void this.fetchServerConfig().then(() => {
      this.refreshEligibleCatalog();
      void this.refreshLiveFeeds();
    });
  }

  private loadListenerPrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(LISTENER_PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.listenerPrefs = {
          location: typeof parsed?.location === 'string' ? parsed.location : '',
          weatherEnabled: parsed?.weatherEnabled !== false,
          entertainmentEnabled: parsed?.entertainmentEnabled !== false,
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

  public getConfig(): AiRadioConfig {
    return this.config;
  }

  public getListenerPrefs(): ListenerRadioPrefs {
    return { ...this.listenerPrefs };
  }

  public getEligiblePool(): EligibleRadioTrack[] {
    return this.eligiblePool;
  }

  public async fetchServerConfig(): Promise<AiRadioConfig> {
    if (typeof window === 'undefined') return this.config;
    try {
      const res = await fetch('/api/ai-radio/config', { cache: 'no-store' });
      if (res.ok) {
        const body = await res.json().catch(() => null);
        if (body?.ok && body.config) {
          this.config = body.config;
          this.refreshEligibleCatalog();
          this.emit();
        }
      }
    } catch { }
    return this.config;
  }

  public applyConfig(next: AiRadioConfig): void {
    this.config = next;
    this.refreshEligibleCatalog();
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
    this.eligiblePool = discoverEligibleNeoSoulRnbTracks(allTracks, this.config, (t) =>
      MusicCatalogService.resolveTrackCover(t)
    );

    // Keep Up Next queue hydrated with fresh eligible Neo Soul / R&B songs
    const validIds = new Set(this.eligiblePool.map((t) => t.id));
    this.upNext = this.upNext.filter((t) => validIds.has(t.id));
    if (this.upNext.length < 5 && this.eligiblePool.length > 0) {
      this.upNext = buildChancellorQueue({
        pool: this.eligiblePool,
        count: 6,
        currentTrack: this.currentTrack,
        recentTrackIds: this.history.recentTrackIds,
        recentArtists: this.history.recentArtists,
        existingQueue: this.upNext,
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
      // Smooth broadcast loudness leveling & true-peak clipping protection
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
    if (track.audioUrl.startsWith('indexeddb://')) {
      const resolved = await AudioStorageService.getAudioUrl(track.id);
      if (resolved) return resolved;
    }
    const authentic = getAuthenticAudioUrl({
      id: track.id,
      title: track.title,
      artistName: track.artistName,
      audioUrl: track.audioUrl,
    });
    return authentic || track.audioUrl;
  }

  private appendLog(type: BroadcastLogEntry['type'], title: string, detail: string): void {
    const entry: BroadcastLogEntry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type,
      title,
      detail,
      timestamp: new Date().toISOString(),
    };
    this.broadcastLog = [entry, ...this.broadcastLog].slice(0, 30);
  }

  private recordTrackHistory(track: EligibleRadioTrack): void {
    this.history.recentTrackIds = [
      track.id,
      ...this.history.recentTrackIds.filter((id) => id !== track.id),
    ].slice(0, 40);
    this.history.recentArtists = [
      track.artistName,
      ...this.history.recentArtists,
    ].slice(0, 20);
    saveRadioRotationHistory(this.history);
    this.recentlyPlayed = [track, ...this.recentlyPlayed.filter((t) => t.id !== track.id)].slice(0, 20);
  }

  private popNextTrack(): EligibleRadioTrack | null {
    if (this.eligiblePool.length === 0) {
      this.refreshEligibleCatalog();
    }
    if (this.eligiblePool.length === 0) return null;

    if (this.upNext.length < 4) {
      this.upNext = buildChancellorQueue({
        pool: this.eligiblePool,
        count: 6,
        currentTrack: this.currentTrack,
        recentTrackIds: this.history.recentTrackIds,
        recentArtists: this.history.recentArtists,
        existingQueue: this.upNext,
      });
    }

    const next = this.upNext.shift() || this.eligiblePool[0] || null;
    if (this.upNext.length < 4) {
      this.upNext = buildChancellorQueue({
        pool: this.eligiblePool,
        count: 6,
        currentTrack: next || this.currentTrack,
        recentTrackIds: this.history.recentTrackIds,
        recentArtists: this.history.recentArtists,
        existingQueue: this.upNext,
      });
    }
    return next;
  }

  // ── Public Broadcast Transport Controls ────────────────────────────────────

  public async tuneIn(): Promise<void> {
    this.init();
    this.errorMessage = null;
    this.externalPauseHook?.();
    this.ensureWebAudioGraph();

    // Fresh broadcast session token invalidates any prior async callbacks
    const token = ++this.sessionToken;
    this.stopAllAudioElements();
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.consecutiveErrors = 0;
    this.completedSongsSinceBreak = 0;

    // Refresh catalog & generate a brand-new randomized rotation for this listening session!
    this.upNext = [];
    this.refreshEligibleCatalog();

    if (this.eligiblePool.length === 0) {
      this.phase = 'error';
      this.errorMessage =
        'No eligible Neo Soul or R&B tracks found in the ChanceTEK One catalog yet.';
      this.emit();
      return;
    }

    // Refresh live weather & entertainment feeds in parallel
    void this.refreshLiveFeeds();

    const openingTrack = this.popNextTrack();
    if (!openingTrack) return;

    this.currentTrack = openingTrack;
    this.phase = 'welcome';
    this.chancellorSpeaking = true;
    this.chancellorSegmentLabel = 'Chancellor — Station Welcome';
    this.chancellorScript = `${OFFICIAL_RADIO_IDENTITY.primaryBranding} Starting us off with "${openingTrack.title}" by ${openingTrack.artistName}.`;
    this.appendLog(
      'welcome',
      'Station Broadcast Live',
      `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} — Hosted by Chancellor`
    );
    this.emit();

    // Deliver Chancellor's opening station welcome before Song 1
    await this.speakChancellorSegment(token, {
      segmentType: 'station-welcome',
      upcomingTrack: {
        title: openingTrack.title,
        artistName: openingTrack.artistName,
        albumTitle: openingTrack.albumTitle,
        genre: openingTrack.subgenre,
      },
    });

    if (this.sessionToken !== token) return;
    await this.playTrackOnActiveDeck(openingTrack, token, false);
  }

  public stop(): void {
    this.sessionToken++;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.phase = 'standby';
    this.chancellorSpeaking = false;
    this.chancellorSegmentLabel = 'Standby';
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;
    this.emit();
  }

  public togglePause(): void {
    if (this.phase === 'standby' || this.phase === 'error') {
      void this.tuneIn();
      return;
    }

    const activeDeck = this.decks?.[this.activeDeckId];
    if (this.phase === 'paused') {
      if (this.audioCtx?.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      if (this.chancellorSpeaking && this.djAudio && this.djAudio.src) {
        this.phase = this.activeCommercialTitle ? 'commercial-break' : 'dj-intro';
        void this.djAudio.play().catch(() => {});
      } else if (activeDeck && activeDeck.track) {
        this.phase = 'playing';
        void activeDeck.audio.play().catch(() => {});
        this.startTickLoop();
      }
      this.emit();
      return;
    }

    // Pause active audio cleanly
    this.stopTickLoop();
    this.decks?.A.audio.pause();
    this.decks?.B.audio.pause();
    this.djAudio?.pause();
    this.commercialAudio?.pause();
    this.phase = 'paused';
    this.emit();
  }

  public async skipTrack(): Promise<void> {
    if (this.phase === 'standby' || !this.decks) return;
    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;

    const next = this.popNextTrack();
    if (!next) {
      this.stop();
      return;
    }

    // Skipped tracks do NOT falsely count as completed songs for the 3-song commercial counter
    await this.playTrackOnActiveDeck(next, token, false);
  }

  public async triggerManualCommercialBreakPreview(): Promise<void> {
    if (this.phase === 'standby' || !this.decks) return;
    const token = ++this.sessionToken;
    this.stopTickLoop();
    this.stopAllAudioElements();
    this.crossfadeInProgress = false;
    this.trackCompletionLocked = false;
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
    this.upNext = buildChancellorQueue({
      pool: this.eligiblePool,
      count: 6,
      currentTrack: this.currentTrack,
      recentTrackIds: this.history.recentTrackIds,
      recentArtists: this.history.recentArtists,
      existingQueue: [],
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
    if (this.djAudio) this.djAudio.volume = effective;
    if (this.commercialAudio) this.commercialAudio.volume = effective;
  }

  // ── Core Broadcast Playback & Equal-Power Crossfade ────────────────────────

  private async playTrackOnActiveDeck(
    track: EligibleRadioTrack,
    token: number,
    fadeIn: boolean
  ): Promise<void> {
    if (!this.decks || this.sessionToken !== token) return;

    const deck = this.decks[this.activeDeckId];
    const other = this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];

    // Detach standby deck cleanly
    other.audio.onended = null;
    other.audio.onerror = null;
    other.audio.pause();
    this.setDeckGain(other, 0);

    this.currentTrack = track;
    this.trackCompletionLocked = false;
    this.crossfadeInProgress = false;
    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;
    this.phase = 'playing';
    this.errorMessage = null;
    this.recordTrackHistory(track);
    this.appendLog('song', `${track.title} — ${track.artistName}`, `${track.subgenre} · ${track.bpm} BPM`);
    this.updateMediaSession(track);
    this.emit();

    try {
      const playableUrl = await this.resolvePlayableTrackUrl(track);
      if (this.sessionToken !== token) return;

      deck.track = track;
      deck.audio.onended = null;
      deck.audio.onerror = null;
      deck.audio.src = playableUrl;
      deck.audio.load();
      this.setDeckGain(deck, fadeIn ? 0.05 : 1);

      deck.audio.onended = () => {
        if (this.sessionToken !== token) return;
        void this.handleActiveTrackCompleted(token);
      };

      deck.audio.onerror = () => {
        if (this.sessionToken !== token) return;
        void this.handlePlaybackError(track, token);
      };

      await deck.audio.play();
      if (this.sessionToken !== token) return;

      this.consecutiveErrors = 0;

      if (fadeIn) {
        this.animateFadeIn(deck, 1.4, token);
      } else {
        this.setDeckGain(deck, 1);
      }

      this.startTickLoop();
      this.emit();
    } catch {
      if (this.sessionToken !== token) return;
      await this.handlePlaybackError(track, token);
    }
  }

  private animateFadeIn(deck: MusicDeck, durationSec: number, token: number): void {
    const startMs = Date.now();
    const totalMs = Math.max(250, durationSec * 1000);
    const step = () => {
      if (this.sessionToken !== token) return;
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

  private async handlePlaybackError(failedTrack: EligibleRadioTrack, token: number): Promise<void> {
    if (this.sessionToken !== token) return;
    this.consecutiveErrors += 1;
    if (this.consecutiveErrors > 5) {
      this.phase = 'error';
      this.errorMessage = 'Audio stream temporarily interrupted. Press Tune In to reconnect.';
      this.stopTickLoop();
      this.emit();
      return;
    }

    const replacement = this.popNextTrack();
    if (!replacement || replacement.id === failedTrack.id) {
      this.stop();
      return;
    }
    await this.playTrackOnActiveDeck(replacement, token, false);
  }

  private startTickLoop(): void {
    this.stopTickLoop();
    this.tickTimer = setInterval(() => this.onBroadcastTick(), 150);
  }

  private stopTickLoop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private onBroadcastTick(): void {
    if (!this.decks || (this.phase !== 'playing' && this.phase !== 'crossfading')) return;
    const deck = this.decks[this.activeDeckId];
    if (!deck.track || deck.audio.paused) return;

    const dur =
      Number.isFinite(deck.audio.duration) && deck.audio.duration > 4
        ? deck.audio.duration
        : deck.track.duration;
    const cur = deck.audio.currentTime || 0;
    const remaining = Math.max(0, dur - cur);

    // Determine whether the NEXT event after this song finishes is a Commercial Break or a Crossfade
    const breakWillFollowThisSong = shouldTriggerCommercialBreak(
      this.completedSongsSinceBreak + 1,
      this.config
    );

    const xfadeSec = Math.max(0, Math.min(10, this.config.crossfadeSeconds || 0));

    // Smooth dual-deck equal-power crossfade ONLY when transitioning directly Song -> Song
    // (When a commercial break follows Song 3, let Song 3 finish completely without interrupting!)
    if (
      !breakWillFollowThisSong &&
      !this.crossfadeInProgress &&
      !this.trackCompletionLocked &&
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
    if (!this.decks || this.crossfadeInProgress || this.sessionToken !== token) return;
    const nextTrack = this.popNextTrack();
    if (!nextTrack) return;

    this.crossfadeInProgress = true;
    this.trackCompletionLocked = true;
    this.phase = 'crossfading';

    const outDeckId = this.activeDeckId;
    const inDeckId: 'A' | 'B' = outDeckId === 'A' ? 'B' : 'A';
    const outDeck = this.decks[outDeckId];
    const inDeck = this.decks[inDeckId];

    try {
      const nextUrl = await this.resolvePlayableTrackUrl(nextTrack);
      if (this.sessionToken !== token) return;

      inDeck.track = nextTrack;
      inDeck.audio.onended = null;
      inDeck.audio.onerror = null;
      inDeck.audio.src = nextUrl;
      inDeck.audio.load();
      this.setDeckGain(inDeck, 0.01);

      await inDeck.audio.play();
      if (this.sessionToken !== token) return;

      // Mark outgoing song as completed (Song 1 -> 2, or Song 2 -> 3)
      this.completedSongsSinceBreak += 1;
      this.totalSongsPlayed += 1;

      const startMs = Date.now();
      const totalMs = Math.max(1200, xfadeSec * 1000);

      await new Promise<void>((resolve) => {
        const tickFade = () => {
          if (this.sessionToken !== token) {
            resolve();
            return;
          }
          const p = Math.min(1, (Date.now() - startMs) / totalMs);
          // Constant-power cos/sin crossfade curve (zero volume dip, zero clipping)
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

      if (this.sessionToken !== token) return;

      // Finalize promotion to incoming deck
      outDeck.audio.onended = null;
      outDeck.audio.onerror = null;
      outDeck.audio.pause();
      this.setDeckGain(outDeck, 0);
      this.setDeckGain(inDeck, 1);

      this.activeDeckId = inDeckId;
      this.currentTrack = nextTrack;
      this.phase = 'playing';
      this.crossfadeInProgress = false;
      this.trackCompletionLocked = false;
      this.recordTrackHistory(nextTrack);
      this.appendLog(
        'song',
        `${nextTrack.title} — ${nextTrack.artistName}`,
        `Smooth ${xfadeSec}s crossfade · ${nextTrack.subgenre} · ${nextTrack.bpm} BPM`
      );
      this.updateMediaSession(nextTrack);

      inDeck.audio.onended = () => {
        if (this.sessionToken !== token) return;
        void this.handleActiveTrackCompleted(token);
      };
      inDeck.audio.onerror = () => {
        if (this.sessionToken !== token) return;
        void this.handlePlaybackError(nextTrack, token);
      };

      this.emit();
    } catch {
      // Fallback to clean immediate handover if crossfade couldn't start standby deck
      this.crossfadeInProgress = false;
      this.trackCompletionLocked = false;
      if (this.sessionToken === token) {
        await this.playTrackOnActiveDeck(nextTrack, token, true);
      }
    }
  }

  private async handleActiveTrackCompleted(token: number): Promise<void> {
    if (this.sessionToken !== token || this.trackCompletionLocked) return;
    this.trackCompletionLocked = true;
    this.stopTickLoop();

    const finishedTrack = this.currentTrack;
    this.completedSongsSinceBreak += 1;
    this.totalSongsPlayed += 1;

    // CORE REQUIREMENT: After every 3 completed songs (or configured frequency), run Commercial Break!
    if (shouldTriggerCommercialBreak(this.completedSongsSinceBreak, this.config)) {
      await this.runCommercialBreak(token);
      return;
    }

    const nextTrack = this.popNextTrack();
    if (!nextTrack) {
      this.stop();
      return;
    }

    // Optional selective Chancellor back-sell / song intro between non-break songs
    const shouldVoiceIntro =
      this.config.djIntroFrequency === 'every-song' ||
      (this.config.djIntroFrequency === 'selective' && this.completedSongsSinceBreak === 2);

    if (shouldVoiceIntro) {
      this.phase = 'dj-intro';
      this.chancellorSpeaking = true;
      this.chancellorSegmentLabel = 'Chancellor — Live DJ Mix Intro';
      this.emit();

      await this.speakChancellorSegment(token, {
        segmentType: 'song-intro',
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

    if (this.sessionToken !== token) return;
    await this.playTrackOnActiveDeck(nextTrack, token, true);
  }

  // ── Automated Commercial Break (Station ID + Optional Weather + Optional Entertainment) ─

  private async runCommercialBreak(token: number): Promise<void> {
    if (this.sessionToken !== token) return;

    this.stopAllAudioElements();
    this.phase = 'commercial-break';
    this.chancellorSpeaking = true;
    this.totalCommercialBreaks += 1;
    this.completedSongsSinceBreak = 0;

    // Pick next rotated approved commercial (avoids recent repeats)
    const spot = pickNextApprovedCommercial(
      this.config.commercials,
      this.history.recentCommercialIds
    );
    if (spot) {
      this.history.recentCommercialIds = [
        spot.id,
        ...this.history.recentCommercialIds.filter((id) => id !== spot.id),
      ].slice(0, 12);
      saveRadioRotationHistory(this.history);
    }

    this.activeCommercialTitle = spot?.title || 'ChanceTEK One AI Internet Radio Station ID';
    this.chancellorSegmentLabel = `Commercial Break · ${this.activeCommercialTitle}`;

    // Refresh live weather & entertainment if enabled (zero fabrication!)
    const includeWeather =
      this.config.weatherEnabled && this.listenerPrefs.weatherEnabled && Boolean(this.weatherReport?.available);

    let entertainmentItem = null;
    if (
      this.config.entertainmentEnabled &&
      this.listenerPrefs.entertainmentEnabled &&
      this.entertainmentReport?.available &&
      this.entertainmentReport.items.length > 0
    ) {
      // Alternate entertainment headline cleanly across breaks without repetition
      this.lastEntertainmentIdx =
        (this.lastEntertainmentIdx + 1) % this.entertainmentReport.items.length;
      entertainmentItem = this.entertainmentReport.items[this.lastEntertainmentIdx];
    }

    const upcomingTrack = this.popNextTrack();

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

    // Case A: Commercial has an approved pre-recorded audio file -> Chancellor introduces it,
    // plays the full commercial recording, then delivers any Weather/Entertainment update!
    if (spot?.audioUrl) {
      await this.speakChancellorSegment(token, {
        segmentType: 'commercial-break',
        commercialIntroOnly: true,
      });
      if (this.sessionToken !== token) return;

      await this.playAudioUrlToCompletion(spot.audioUrl, token, 'commercial');
      if (this.sessionToken !== token) return;

      if (includeWeather || entertainmentItem) {
        await this.speakChancellorSegment(token, {
          segmentType: 'commercial-break',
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
    } else {
      // Case B: Chancellor delivers the full approved Station ID Commercial + optional Weather + optional Entertainment
      await this.speakChancellorSegment(token, {
        segmentType: 'commercial-break',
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
    }

    if (this.sessionToken !== token) return;

    this.chancellorSpeaking = false;
    this.activeCommercialTitle = null;

    if (upcomingTrack) {
      await this.playTrackOnActiveDeck(upcomingTrack, token, true);
    } else {
      this.stop();
    }
  }

  private async speakChancellorSegment(
    token: number,
    payload: Record<string, any>
  ): Promise<void> {
    if (typeof window === 'undefined' || this.sessionToken !== token) return;

    try {
      const res = await fetch('/api/ai-radio/chancellor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (this.sessionToken !== token) return;

      const body = await res.json().catch(() => null);
      if (body?.script) {
        this.chancellorScript = body.script;
        this.emit();
      }

      if (body?.audioUrl) {
        await this.playAudioUrlToCompletion(body.audioUrl, token, 'dj');
      } else {
        // Graceful fallback if TTS API is unavailable: brief readable on-air display pause
        await new Promise<void>((resolve) => setTimeout(resolve, 2_200));
      }
    } catch {
      await new Promise<void>((resolve) => setTimeout(resolve, 1_500));
    } finally {
      if (this.sessionToken === token) {
        this.chancellorSpeaking = false;
        this.emit();
      }
    }
  }

  private playAudioUrlToCompletion(
    url: string,
    token: number,
    slot: 'dj' | 'commercial'
  ): Promise<void> {
    return new Promise((resolve) => {
      if (this.sessionToken !== token || !url) {
        resolve();
        return;
      }

      const audio = new Audio(url);
      audio.volume = this.isMuted ? 0 : this.volume;
      (audio as any).playsInline = true;
      audio.setAttribute('playsinline', 'true');

      if (slot === 'dj') {
        this.djAudio?.pause();
        this.djAudio = audio;
      } else {
        this.commercialAudio?.pause();
        this.commercialAudio = audio;
      }

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        resolve();
      };

      // Safety watchdog so a stalled stream can never freeze the radio broadcast
      const watchdog = setTimeout(done, 45_000);
      audio.onended = () => {
        clearTimeout(watchdog);
        done();
      };
      audio.onerror = () => {
        clearTimeout(watchdog);
        done();
      };

      audio.play().catch(() => {
        clearTimeout(watchdog);
        done();
      });
    });
  }

  private stopAllAudioElements(): void {
    if (this.decks) {
      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        d.audio.onended = null;
        d.audio.onerror = null;
        d.audio.pause();
      }
    }
    if (this.djAudio) {
      this.djAudio.onended = null;
      this.djAudio.onerror = null;
      this.djAudio.pause();
      this.djAudio.src = '';
      this.djAudio = null;
    }
    if (this.commercialAudio) {
      this.commercialAudio.onended = null;
      this.commercialAudio.onerror = null;
      this.commercialAudio.pause();
      this.commercialAudio.src = '';
      this.commercialAudio = null;
    }
  }

  private updateMediaSession(track: EligibleRadioTrack): void {
    if (typeof window === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const absCover = track.coverUrl.startsWith('http')
        ? track.coverUrl
        : `${window.location.origin}${track.coverUrl.startsWith('/') ? '' : '/'}${track.coverUrl}`;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artistName,
        album: `${OFFICIAL_RADIO_IDENTITY.stationNameTitle} · Hosted by Chancellor`,
        artwork: [
          { src: absCover, sizes: '96x96' },
          { src: absCover, sizes: '192x192' },
          { src: absCover, sizes: '512x512' },
        ],
      });
      navigator.mediaSession.playbackState = 'playing';
      navigator.mediaSession.setActionHandler('play', () => {
        if (this.phase === 'paused' || this.phase === 'standby') this.togglePause();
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
        // Gentle resonant voice waveform bars while Chancellor is speaking on-air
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
      isLive:
        this.phase === 'welcome' ||
        this.phase === 'dj-intro' ||
        this.phase === 'playing' ||
        this.phase === 'crossfading' ||
        this.phase === 'commercial-break',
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
      spectrum: this.readSpectrum(),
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

