/**
 * DJChanceMix — Real-Time Dual-Deck Web Audio Mixing & Touchscreen Scratch Engine (Pro Edition)
 *
 * Independent Deck A & Deck B playback channels with:
 * - Web Audio API signal graph:
 *   [MediaElementSource | AudioWorklet ScratchNode] -> LUFS Normalize Gain -> Bass-Swap LowShelf EQ
 *   -> Trim Gain -> Crossfade Gain -> Master Bus -> DJ Color Sweep Filter (LPF/HPF)
 *   -> Brickwall True-Peak Limiter (-1.0 dBTP) -> Analyser -> Output
 * - Real-time bidirectional Touchscreen DJ Scratching (forward & reverse PCM AudioWorklet with
 *   4-point Hermite cubic interpolation, click-free de-click envelopes, and sample-accurate fader gate)
 * - Authentic 33⅓ RPM Vinyl Physics (slipmat inertia, motor torque recovery, Vinyl Brake, Vinyl Stop,
 *   Short/Long Backspin, Reverse Playback, Needle Drop, and all 12 DJ scratch techniques)
 * - Bulletproof Continuous Full-Playlist Auto-Mixing:
 *   * Dual-deck autoplay unlocking inside the first user gesture (eliminates iOS/Android Deck B lock!)
 *   * Dual timer + native `timeupdate` trigger monitoring (survives mobile/background timer throttling)
 *   * Automatic error skip + unlocked-deck hot-swap fallback (playback NEVER stops after 1 song!)
 * - Strict anti-duplicate guard on automatic deck loading (never auto-loads the same song onto both decks)
 * - Manual scratching overrides AutoMix on the manipulated deck while the other deck keeps playing,
 *   and signals AI Radio DJ not to interrupt active live performances
 * - Mobile-thermal safe (zero idle animation loops when paused/hidden)
 */

import {
  computeEchoDelaySec,
  CrossfadeCurve,
  DeckEchoState,
  DeckId,
  DeckScratchSnapshot,
  DeckSnapshot,
  DEFAULT_DECK_ECHO_STATE,
  DEFAULT_MIX_CONFIGURATION,
  DEFAULT_SCRATCH_SETTINGS,
  DJTrackSource,
  EchoBeatDivision,
  MixConfiguration,
  MixerEngineSnapshot,
  MixMode,
  SCRATCH_MODE_PRESETS,
  ScratchSettings,
  ScratchSkillMode,
  ScratchTechniqueId,
  TrackAudioAnalysis,
  TransitionPhase,
  TransitionPlan,
} from '@/types/djchancemix';
import { hashAudioReference, resolveAuthorizedPlayableUrl } from './audioSourceProvider';
import { buildFallbackAnalysis, TrackAnalyzerService } from './analyzerService';
import { planTransition } from './transitionIntelligence';
import { reportClientAiMetric } from '@/lib/telemetry/wyresClient';
import {
  angularVelocityToPlaybackRate,
  classifyScratchDirection,
  createInitialVinylPhysicsState,
  evaluateScratchTechniqueFrame,
  stepVinylPhysics,
  VINYL_NOMINAL_RAD_PER_SEC,
  VinylPhysicsState,
} from './scratch/vinylPhysics';
import {
  DeckScratchProcessorNode,
  decodeTrackAudioBuffer,
  getCachedDeckAudioBuffer,
  isMobileOrConstrainedDevice,
  ScratchEngineKind,
} from './scratch/scratchAudioEngine';

/** Minimal valid 44-byte silent WAV data URI used solely to unlock standby HTMLAudioElements on iOS/Android. */
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export interface LiveScratchTelemetry {
  deckId: DeckId;
  angleRad: number;
  velocity: number;
  direction: 'forward' | 'backward' | 'stopped';
  positionSec: number;
  durationSec: number;
  isTouching: boolean;
  isScratchActive: boolean;
  faderGateOpen: boolean;
  activeTechnique: ScratchTechniqueId | null;
  timestampMs: number;
}

interface ActiveTechniqueState {
  id: ScratchTechniqueId;
  startedAtMs: number;
  wasPlayingBefore: boolean;
  anchorPosSec: number;
}

interface DeckChannel {
  id: DeckId;
  audio: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  scratchNode: DeckScratchProcessorNode | null;
  normGainNode: GainNode | null;
  bassEqNode: BiquadFilterNode | null;
  xfadeGainNode: GainNode | null;
  trimGainNode: GainNode | null;
  // Per-Deck Post-Fader Beat-Synced Echo FX Nodes
  echoSendGainNode: GainNode | null;
  echoDelayNode: DelayNode | null;
  echoFilterNode: BiquadFilterNode | null;
  echoFeedbackGainNode: GainNode | null;
  echoReturnGainNode: GainNode | null;
  echo: DeckEchoState;
  echoOutTimer: ReturnType<typeof setTimeout> | null;
  track: DJTrackSource | null;
  analysis: TrackAudioAnalysis | null;
  status: DeckSnapshot['status'];
  volume: number;
  gainApplied: number;
  bassEqDb: number;
  error: string | null;
  loadedSrc: string;
  autoplayUnlocked: boolean;
  // Real-time Vinyl & Scratch State
  physics: VinylPhysicsState;
  scratchActive: boolean;
  scratchPosSec: number;
  wasPlayingBeforeScratch: boolean;
  faderGateOpen: boolean;
  cuePointSec: number;
  bufferReady: boolean;
  activeTechnique: ActiveTechniqueState | null;
  lastTouchMoveMs: number;
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Evaluates crossfade gain pair (outGain, inGain) for progress p in [0, 1].
 */
export function computeCrossfadeGains(
  progress: number,
  curve: CrossfadeCurve,
  loudnessDeltaDb = 0
): { outGain: number; inGain: number } {
  const p = Math.max(0, Math.min(1, progress));
  switch (curve) {
    case 'linear':
      return { outGain: 1 - p, inGain: p };

    case 'adaptive': {
      const s = p * p * (3 - 2 * p);
      return {
        outGain: Math.cos(s * Math.PI * 0.5),
        inGain: Math.sin(s * Math.PI * 0.5),
      };
    }

    case 'volume-aware': {
      const eqOut = Math.cos(p * Math.PI * 0.5);
      const eqIn = Math.sin(p * Math.PI * 0.5);
      const comp = Math.max(-0.15, Math.min(0.15, loudnessDeltaDb * 0.015));
      return {
        outGain: Math.max(0, Math.min(1, eqOut * (1 + comp * p))),
        inGain: Math.max(0, Math.min(1, eqIn * (1 - comp * (1 - p)))),
      };
    }

    case 'equal-power':
    default:
      return {
        outGain: Math.cos(p * Math.PI * 0.5),
        inGain: Math.sin(p * Math.PI * 0.5),
      };
  }
}

function setPreservesPitch(audio: HTMLAudioElement, preserve: boolean) {
  const el = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ('preservesPitch' in el) el.preservesPitch = preserve;
  if ('mozPreservesPitch' in el) el.mozPreservesPitch = preserve;
  if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = preserve;
}

const ZERO_SPECTRUM = new Array<number>(16).fill(0);

export class DualDeckMixerEngine {
  private audioCtx: AudioContext | null = null;
  private masterGainNode: GainNode | null = null;
  private djFilterNode: BiquadFilterNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private analyserTimeData: Uint8Array<ArrayBuffer> | null = null;
  private analyserFreqData: Uint8Array<ArrayBuffer> | null = null;
  private webAudioActive = false;
  private scratchEngineKind: ScratchEngineKind = 'html-fallback';

  private decks: Record<DeckId, DeckChannel>;
  private activeDeckId: DeckId = 'A';
  private config: MixConfiguration = { ...DEFAULT_MIX_CONFIGURATION };
  private scratchSettings: ScratchSettings = { ...DEFAULT_SCRATCH_SETTINGS };
  private masterVolume = 0.9;
  private isMuted = false;
  private crossfaderPosition = 0; // 0 = full Deck A, 1 = full Deck B
  private manualCrossfaderOverride = false;
  private manualScratchOverride = false;
  private djFilterAmount = 0; // -1 = low-pass, 0 = bypass, +1 = high-pass

  private transitionPhase: TransitionPhase = 'idle';
  private transitionProgress = 0;
  private activePlan: TransitionPlan | null = null;
  private transitionStartedAtMs = 0;
  private transitionInitialRateB = 1;
  private transitionInFlight = false;
  private consecutiveErrorSkips = 0;
  /** BeatSync: gently glides the promoted deck from its locked tempo back to natural 1.0x after the blend */
  private tempoGlide: { deckId: DeckId; fromRate: number; startedAtMs: number; durationMs: number } | null = null;

  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private scratchRafId: number | null = null;
  private lastScratchRafMs = 0;
  private lastTickEmitMs = 0;

  private listeners = new Set<(snap: MixerEngineSnapshot) => void>();
  private scratchTelemetryListeners = new Set<(telemetry: LiveScratchTelemetry) => void>();
  private onRequestNextTrack?: (currentActiveTrackId?: string) => DJTrackSource | null;
  private onTrackAdvanced?: (newActiveTrack: DJTrackSource) => void;
  private onBeforePlayExternalPause?: () => void;
  private onQueueCompleted?: (lastTrack: DJTrackSource | null) => void;
  private userPaused = true;
  private visibilityCleanup: (() => void) | null = null;

  constructor() {
    this.decks = {
      A: this.createDeckChannel('A'),
      B: this.createDeckChannel('B'),
    };
    this.bindBackgroundContinuityGuards();
  }

  /**
   * Keeps DJChanceMix playlists & active audio continuously playing when iPhone, iPad,
   * or Android devices turn off / lock the screen or switch apps.
   */
  private bindBackgroundContinuityGuards() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const keepAudioAlive = () => {
      // Restart smooth 60fps vinyl turntable spin immediately upon returning to screen!
      if (!document.hidden) {
        this.ensurePlatterSpinning();
      }
      if (this.userPaused) return;
      const active = this.decks[this.activeDeckId];
      if (!active.track || active.audio.ended || active.scratchActive) return;

      if (this.audioCtx && this.audioCtx.state !== 'running') {
        void this.audioCtx.resume().catch(() => { });
      }
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch { }
      }
      if (active.audio.paused) {
        void active.audio.play().catch(() => { });
      }
      if (this.transitionPhase === 'mixing') {
        const next = this.decks[this.getNextDeckId()];
        if (next.track && next.audio.paused && !next.audio.ended) {
          void next.audio.play().catch(() => { });
        }
      }
      // Restart smooth 60fps vinyl turntable spin immediately upon returning to screen!
      if (!document.hidden) {
        this.ensurePlatterSpinning();
      }
    };

    document.addEventListener('visibilitychange', keepAudioAlive);
    window.addEventListener('pageshow', keepAudioAlive);
    window.addEventListener('pagehide', keepAudioAlive);
    this.visibilityCleanup = () => {
      document.removeEventListener('visibilitychange', keepAudioAlive);
      window.removeEventListener('pageshow', keepAudioAlive);
      window.removeEventListener('pagehide', keepAudioAlive);
    };
  }

  private createDeckChannel(id: DeckId): DeckChannel {
    const audio =
      typeof window !== 'undefined' ? new Audio() : ({} as HTMLAudioElement);
    if (typeof window !== 'undefined') {
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      (audio as any).playsInline = true;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      audio.setAttribute('x-webkit-airplay', 'allow');
      setPreservesPitch(audio, true);
      audio.addEventListener('ended', () => this.handleDeckEnded(id));
      audio.addEventListener('error', () => this.handleDeckError(id));
      const onDeckAudioStart = () => {
        this.startSchedulerLoop();
        if (typeof document === 'undefined' || !document.hidden) {
          this.startScratchLoop();
        }
      };
      audio.addEventListener('play', onDeckAudioStart);
      audio.addEventListener('playing', onDeckAudioStart);
      audio.addEventListener('pause', () => {
        // Screen-lock / background continuity guard: if OS paused the active deck while screen turned off
        // and user did NOT press Pause, immediately resume so playlists never stop with screen off.
        if (
          id === this.activeDeckId &&
          !this.userPaused &&
          !audio.ended &&
          audio.src &&
          typeof document !== 'undefined' &&
          document.hidden &&
          !this.decks[id]?.scratchActive &&
          this.transitionPhase !== 'mixing'
        ) {
          if (this.audioCtx && this.audioCtx.state !== 'running') {
            void this.audioCtx.resume().catch(() => { });
          }
          void audio.play().catch(() => { });
        }
      });
      audio.addEventListener('timeupdate', () => {
        if (id === this.activeDeckId) {
          // When screen is off (document.hidden), mobile browsers throttle setInterval;
          // drive active crossfades directly from native audio timeupdate events!
          if (typeof document !== 'undefined' && document.hidden && this.transitionPhase === 'mixing') {
            this.onTick();
          } else {
            this.checkAutoTransitionTrigger();
          }
        }
      });
      audio.addEventListener('loadedmetadata', () => {
        if (id === this.activeDeckId || id === this.getNextDeckId()) {
          this.syncDeckEchoDSP(this.decks[id]);
          this.recomputeTransitionPlan();
          this.emit();
        }
      });
    }

    return {
      id,
      audio,
      sourceNode: null,
      scratchNode: null,
      normGainNode: null,
      bassEqNode: null,
      xfadeGainNode: null,
      trimGainNode: null,
      echoSendGainNode: null,
      echoDelayNode: null,
      echoFilterNode: null,
      echoFeedbackGainNode: null,
      echoReturnGainNode: null,
      echo: { ...DEFAULT_DECK_ECHO_STATE },
      echoOutTimer: null,
      track: null,
      analysis: null,
      status: 'empty',
      volume: 1,
      gainApplied: id === 'A' ? 1 : 0,
      bassEqDb: 0,
      error: null,
      loadedSrc: '',
      autoplayUnlocked: false,
      physics: createInitialVinylPhysicsState(),
      scratchActive: false,
      scratchPosSec: 0,
      wasPlayingBeforeScratch: false,
      faderGateOpen: true,
      cuePointSec: 0,
      bufferReady: false,
      activeTechnique: null,
      lastTouchMoveMs: 0,
    };
  }

  /**
   * Unlocks BOTH Deck A and Deck B HTMLAudioElements + AudioContext inside a user tap/click
   * so iOS Safari, Android Chrome, and Desktop browsers never block automated Track 2..N transitions!
   */
  public unlockDecksInUserGesture(skipDeckId?: DeckId) {
    if (typeof window === 'undefined') return;
    this.ensureWebAudioGraph();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => { });
    }

    for (const id of ['A', 'B'] as DeckId[]) {
      if (id === skipDeckId) continue;
      const ch = this.decks[id];
      if (ch.autoplayUnlocked) continue;
      if (!ch.audio.paused) {
        ch.autoplayUnlocked = true;
        continue;
      }

      const hadRealSrc = Boolean(ch.loadedSrc);
      const prevMuted = ch.audio.muted;
      try {
        if (!hadRealSrc && !ch.audio.src) {
          ch.audio.src = SILENT_WAV_DATA_URI;
        }
        ch.audio.muted = true;
        const p = ch.audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            // Never pause a deck that is actively playing or transitioning!
            if (
              ch.status !== 'playing' &&
              ch.status !== 'transitioning' &&
              !this.transitionInFlight &&
              this.transitionPhase !== 'mixing'
            ) {
              ch.audio.pause();
              try {
                ch.audio.currentTime = 0;
              } catch { }
            }
            ch.audio.muted = prevMuted;
            ch.autoplayUnlocked = true;
          }).catch(() => {
            ch.audio.muted = prevMuted;
          });
        } else {
          ch.audio.muted = prevMuted;
        }
      } catch {
        ch.audio.muted = prevMuted;
      }
    }
  }

  /**
   * Signals the platform (including AI Radio DJ) whether manual DJ scratching is active.
   */
  private setManualScratchOverrideState(active: boolean) {
    this.manualScratchOverride = active;
    if (typeof window !== 'undefined') {
      (window as any).__CHANCETEK_DJ_MANUAL_ACTIVE = active;
      try {
        window.dispatchEvent(
          new CustomEvent('chancetek:dj-manual-mode', { detail: { active } })
        );
      } catch { }
    }
  }

  /**
   * Initializes Web Audio DSP graph & AudioWorklet scratch processors inside a user gesture.
   */
  private ensureWebAudioGraph(): boolean {
    if (typeof window === 'undefined') return false;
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
      // Auto-resume AudioContext if iOS/Android briefly interrupts it when locking the screen
      this.audioCtx.onstatechange = () => {
        if (
          !this.userPaused &&
          this.audioCtx &&
          this.audioCtx.state !== 'running' &&
          this.audioCtx.state !== 'closed'
        ) {
          void this.audioCtx.resume().catch(() => { });
        }
      };

      this.masterGainNode = this.audioCtx.createGain();
      this.masterGainNode.gain.value = this.isMuted ? 0 : this.masterVolume;

      // Master DJ Club Filter Sweep (allpass at 0, lowpass when < 0, highpass when > 0)
      this.djFilterNode = this.audioCtx.createBiquadFilter();
      this.djFilterNode.type = 'allpass';
      this.djFilterNode.frequency.value = 1000;
      this.djFilterNode.Q.value = 1.2;

      // Brickwall True-Peak Limiter (-1.0 dB threshold, 20:1 ratio)
      this.limiterNode = this.audioCtx.createDynamicsCompressor();
      this.limiterNode.threshold.value = -1.0;
      this.limiterNode.knee.value = 0;
      this.limiterNode.ratio.value = 20;
      this.limiterNode.attack.value = 0.002;
      this.limiterNode.release.value = 0.08;

      this.analyserNode = this.audioCtx.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.78;
      this.analyserTimeData = new Uint8Array(new ArrayBuffer(this.analyserNode.frequencyBinCount));
      this.analyserFreqData = new Uint8Array(new ArrayBuffer(this.analyserNode.frequencyBinCount));

      this.masterGainNode.connect(this.djFilterNode);
      this.djFilterNode.connect(this.limiterNode);
      this.limiterNode.connect(this.analyserNode);
      this.analyserNode.connect(this.audioCtx.destination);

      for (const id of ['A', 'B'] as DeckId[]) {
        const ch = this.decks[id];
        ch.sourceNode = this.audioCtx.createMediaElementSource(ch.audio);
        ch.normGainNode = this.audioCtx.createGain();
        ch.bassEqNode = this.audioCtx.createBiquadFilter();
        ch.bassEqNode.type = 'lowshelf';
        ch.bassEqNode.frequency.value = 140;
        ch.bassEqNode.gain.value = 0;
        ch.trimGainNode = this.audioCtx.createGain();
        ch.trimGainNode.gain.value = ch.volume;
        ch.xfadeGainNode = this.audioCtx.createGain();
        ch.xfadeGainNode.gain.value = id === this.activeDeckId ? 1 : 0;

        ch.sourceNode.connect(ch.normGainNode);
        ch.normGainNode.connect(ch.bassEqNode);
        ch.bassEqNode.connect(ch.trimGainNode);
        ch.trimGainNode.connect(ch.xfadeGainNode);
        ch.xfadeGainNode.connect(this.masterGainNode);

        // Per-Deck Post-Fader Beat-Synced Echo Delay Network (Deck A & Deck B independent)
        ch.echoSendGainNode = this.audioCtx.createGain();
        ch.echoSendGainNode.gain.value = ch.echo.enabled ? ch.echo.wet : 0;
        ch.echoDelayNode = this.audioCtx.createDelay(2.0);
        ch.echoDelayNode.delayTime.value = computeEchoDelaySec(
          ch.analysis?.bpm || ch.track?.bpm || 120,
          ch.echo.beatDivision
        );
        ch.echoFilterNode = this.audioCtx.createBiquadFilter();
        ch.echoFilterNode.type = 'lowpass';
        ch.echoFilterNode.frequency.value = 2800;
        ch.echoFilterNode.Q.value = 0.85;
        ch.echoFeedbackGainNode = this.audioCtx.createGain();
        ch.echoFeedbackGainNode.gain.value = Math.min(0.85, Math.max(0, ch.echo.feedback));
        ch.echoReturnGainNode = this.audioCtx.createGain();
        ch.echoReturnGainNode.gain.value = 1;

        ch.xfadeGainNode.connect(ch.echoSendGainNode);
        ch.echoSendGainNode.connect(ch.echoDelayNode);
        ch.echoDelayNode.connect(ch.echoFilterNode);
        ch.echoFilterNode.connect(ch.echoFeedbackGainNode);
        ch.echoFeedbackGainNode.connect(ch.echoDelayNode);
        ch.echoFilterNode.connect(ch.echoReturnGainNode);
        ch.echoReturnGainNode.connect(this.masterGainNode);

        // Attach real-time bidirectional AudioWorklet Scratch node directly into the same deck channel strip!
        const scratchNode = new DeckScratchProcessorNode(
          id,
          this.audioCtx,
          ch.normGainNode,
          (posSec, rate) => {
            ch.scratchPosSec = posSec;
            if (!ch.physics.isTouching && ch.scratchActive) {
              ch.physics.velocity = rate;
            }
          }
        );
        ch.scratchNode = scratchNode;
        void scratchNode.initialize().then((kind) => {
          this.scratchEngineKind = kind;
          if (ch.track) {
            void this.prepareDeckScratchBuffer(id, ch.track);
          }
          this.emit();
        });
      }

      this.webAudioActive = true;
      this.applyDjFilter(this.djFilterAmount);
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => { });
      }
      return true;
    } catch (err) {
      console.warn('[DJChanceMix] Web Audio graph fallback to dual HTMLAudioElement mixing:', err);
      this.webAudioActive = false;
      return false;
    }
  }

  /**
   * Decodes and transfers stereo PCM audio for a loaded track directly into the deck's AudioWorklet
   * so touching the vinyl platter manipulates REAL forward & reverse audio with ultra-low latency.
   */
  private async prepareDeckScratchBuffer(deckId: DeckId, track: DJTrackSource): Promise<void> {
    if (!this.audioCtx) return;
    const ch = this.decks[deckId];
    if (!ch.scratchNode) return;

    if (ch.scratchNode.hasBufferFor(track.id)) {
      ch.bufferReady = true;
      return;
    }

    const cached = getCachedDeckAudioBuffer(track.id);
    if (cached) {
      if (ch.track?.id !== track.id) return;
      ch.scratchNode.loadAudioBuffer(track.id, cached);
      ch.bufferReady = true;
      this.emit();
      return;
    }

    const decoded = await decodeTrackAudioBuffer(this.audioCtx, track);
    if (!decoded || ch.track?.id !== track.id) return;
    ch.scratchNode.loadAudioBuffer(track.id, decoded);
    ch.bufferReady = true;

    // If the user already latched a scratch technique / Reverse / Brake while decoding was finishing,
    // immediately engage real-time AudioWorklet scratch playback so audio kicks in seamlessly!
    if (ch.activeTechnique || ch.physics.reversePlayback || ch.physics.braking) {
      const livePos = Number.isFinite(ch.audio.currentTime) && ch.audio.currentTime > 0
        ? ch.audio.currentTime
        : ch.scratchPosSec;
      if (!ch.audio.paused) {
        ch.audio.pause();
      }
      ch.scratchActive = true;
      ch.scratchPosSec = livePos;
      ch.scratchNode.engage(
        livePos,
        ch.physics.reversePlayback ? -1.0 : ch.physics.velocity || 0,
        ch.faderGateOpen ? 1.0 : 0.0
      );
      ch.status = 'playing';
      this.startScratchLoop();
    }
    this.emit();
  }

  public setCallbacks(cbs: {
    onRequestNextTrack?: (currentActiveTrackId?: string) => DJTrackSource | null;
    onTrackAdvanced?: (track: DJTrackSource) => void;
    onBeforePlayExternalPause?: () => void;
    onQueueCompleted?: (lastTrack: DJTrackSource | null) => void;
  }) {
    this.onRequestNextTrack = cbs.onRequestNextTrack;
    this.onTrackAdvanced = cbs.onTrackAdvanced;
    this.onBeforePlayExternalPause = cbs.onBeforePlayExternalPause;
    this.onQueueCompleted = cbs.onQueueCompleted;
  }

  public subscribe(listener: (snap: MixerEngineSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  /**
   * High-frequency (~60fps) platter telemetry stream for VinylTurntable DOM animation & Scratch Trainer.
   * Does not trigger full React state updates on every animation frame.
   */
  public subscribeScratchTelemetry(listener: (t: LiveScratchTelemetry) => void): () => void {
    this.scratchTelemetryListeners.add(listener);
    return () => this.scratchTelemetryListeners.delete(listener);
  }

  private emitScratchTelemetry(ch: DeckChannel) {
    if (this.scratchTelemetryListeners.size === 0) return;
    const dur =
      Number.isFinite(ch.audio.duration) && ch.audio.duration > 0
        ? ch.audio.duration
        : ch.scratchNode?.getDurationSec() || ch.analysis?.duration || ch.track?.duration || 0;
    const pos = ch.scratchActive
      ? ch.scratchPosSec
      : Number.isFinite(ch.audio.currentTime)
        ? ch.audio.currentTime
        : 0;
    const vel = ch.scratchActive
      ? ch.physics.velocity
      : !ch.audio.paused
        ? ch.audio.playbackRate || 1
        : 0;

    const payload: LiveScratchTelemetry = {
      deckId: ch.id,
      angleRad: ch.physics.angleRad,
      velocity: vel,
      direction: classifyScratchDirection(vel),
      positionSec: pos,
      durationSec: dur,
      isTouching: ch.physics.isTouching,
      isScratchActive: ch.scratchActive,
      faderGateOpen: ch.faderGateOpen,
      activeTechnique: ch.activeTechnique?.id || (ch.physics.reversePlayback ? 'reverse' : null),
      timestampMs: Date.now(),
    };
    this.scratchTelemetryListeners.forEach((fn) => fn(payload));
  }

  // ── Scratch Configuration & Real-Time Platter Controls ────────────────

  public updateScratchSettings(partial: Partial<ScratchSettings>) {
    this.scratchSettings = { ...this.scratchSettings, ...partial };
    this.emit();
  }

  public setScratchSkillMode(skillMode: ScratchSkillMode) {
    this.scratchSettings = { ...SCRATCH_MODE_PRESETS[skillMode].settings };
    this.emit();
  }

  public getScratchSettings(): ScratchSettings {
    return { ...this.scratchSettings };
  }

  public resumeAutoMixFromScratch() {
    for (const id of ['A', 'B'] as DeckId[]) {
      const ch = this.decks[id];
      ch.physics.reversePlayback = false;
      ch.physics.braking = null;
      ch.physics.backspin = null;
      ch.activeTechnique = null;
      ch.faderGateOpen = true;
      if (ch.scratchActive && !ch.physics.isTouching) {
        this.handOffScratchToNormalPlayback(ch, ch.wasPlayingBeforeScratch);
      }
    }
    this.manualCrossfaderOverride = false;
    this.setManualScratchOverrideState(false);
    this.recomputeTransitionPlan();
    this.emit();
  }

  /**
   * Ensures a deck is audible when scratched (if the other deck is stopped or crossfader was all the way away).
   */
  private ensureDeckAudibleForScratch(ch: DeckChannel) {
    const other = this.decks[ch.id === 'A' ? 'B' : 'A'];
    const otherPlaying = !other.audio.paused || other.scratchActive;
    if (!otherPlaying) {
      this.activeDeckId = ch.id;
      this.crossfaderPosition = ch.id === 'A' ? 0 : 1;
      this.applyDeckGainAndEq(ch, 1, 0);
      this.applyDeckGainAndEq(other, 0, 0);
    } else if (ch.gainApplied < 0.08) {
      // Blend center so both live beat (other deck) and scratched deck are immediately audible!
      this.crossfaderPosition = 0.5;
      this.manualCrossfaderOverride = true;
      const { outGain: gA, inGain: gB } = computeCrossfadeGains(0.5, this.config.crossfadeCurve);
      this.applyDeckGainAndEq(this.decks.A, gA, this.decks.A.bassEqDb);
      this.applyDeckGainAndEq(this.decks.B, gB, this.decks.B.bassEqDb);
    }
    this.applyNormalizationToDeck(ch);
  }

  /**
   * Hands a deck smoothly from normal HTMLAudioElement playback into the real-time AudioWorklet Scratch Engine.
   */
  private engageScratchAudio(ch: DeckChannel, initialRate = 0, initialGate = 1.0): boolean {
    if (!ch.track) return false;
    this.unlockDecksInUserGesture();
    this.onBeforePlayExternalPause?.();

    const curPos = ch.scratchActive
      ? ch.scratchPosSec
      : Number.isFinite(ch.audio.currentTime)
        ? ch.audio.currentTime
        : 0;

    if (!ch.scratchActive) {
      ch.wasPlayingBeforeScratch = !ch.audio.paused;
      ch.scratchPosSec = curPos;
    }

    // Temporarily override AutoMix while user manually manipulates this deck!
    this.setManualScratchOverrideState(true);
    if (this.transitionPhase === 'mixing') {
      // Yield control immediately to the human DJ's hands
      this.transitionPhase = 'idle';
      this.transitionInFlight = false;
      this.transitionProgress = 0;
    }

    this.ensureDeckAudibleForScratch(ch);

    if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
      if (!ch.audio.paused) {
        ch.audio.pause();
      }
      ch.scratchActive = true;
      ch.scratchNode.engage(curPos, initialRate, initialGate);
      ch.status = 'playing';
      this.startScratchLoop();
      this.startSchedulerLoop();
      return true;
    }

    // Buffer still decoding or CORS-opaque: trigger background decode & use HTML scrub fallback
    if (this.audioCtx && ch.track) {
      void this.prepareDeckScratchBuffer(ch.id, ch.track);
    }
    ch.scratchActive = true;
    this.startScratchLoop();
    return false;
  }

  /**
   * Smoothly hands off a deck from AudioWorklet scratch playback back to normal HTMLAudioElement playback
   * at the exact millisecond position where the vinyl settled.
   */
  private handOffScratchToNormalPlayback(ch: DeckChannel, resumePlaying: boolean) {
    if (!ch.scratchActive) return;
    const finalPos = ch.scratchNode ? ch.scratchNode.disengage() : ch.scratchPosSec;
    ch.scratchActive = false;
    ch.activeTechnique = null;
    ch.faderGateOpen = true;
    ch.physics.braking = null;
    ch.physics.backspin = null;
    ch.physics.velocity = resumePlaying ? ch.audio.playbackRate || 1 : 0;

    const dur = Number.isFinite(ch.audio.duration) && ch.audio.duration > 0 ? ch.audio.duration : 0;
    const safePos = dur > 0 ? Math.max(0, Math.min(dur - 0.15, finalPos)) : Math.max(0, finalPos);
    ch.scratchPosSec = safePos;

    try {
      ch.audio.currentTime = safePos;
    } catch { }

    if (resumePlaying && ch.track) {
      ch.status = 'playing';
      void ch.audio.play().catch(() => { });
      this.startSchedulerLoop();
      this.startScratchLoop();
    } else if (ch.track) {
      ch.audio.pause();
      ch.status = 'paused';
    }

    // If neither deck is being touched / reversed / actively scratched, release manual AutoMix lock
    const anyManual =
      this.decks.A.scratchActive ||
      this.decks.B.scratchActive ||
      this.decks.A.physics.isTouching ||
      this.decks.B.physics.isTouching ||
      this.decks.A.physics.reversePlayback ||
      this.decks.B.physics.reversePlayback;
    if (!anyManual) {
      this.setManualScratchOverrideState(false);
    }

    this.emitScratchTelemetry(ch);
    this.emit();
  }

  /**
   * Called on `pointerdown` when a finger touches Deck A or Deck B's vinyl platter.
   */
  public beginPlatterTouch(deckId: DeckId) {
    const ch = this.decks[deckId];
    if (!ch.track) return;

    ch.physics.isTouching = true;
    ch.physics.braking = null;
    ch.physics.backspin = null;
    ch.activeTechnique = null;
    ch.physics.velocity = 0;
    ch.lastTouchMoveMs = performance.now();

    const workletEngaged = this.engageScratchAudio(ch, 0, ch.faderGateOpen ? 1.0 : 0.0);
    if (!workletEngaged && !ch.audio.paused) {
      ch.audio.pause();
    }

    this.emitScratchTelemetry(ch);
    this.emit();
  }

  /**
   * Called on `pointermove` as the user's finger rotates the vinyl platter.
   * Positive `deltaAngleRad` = clockwise (forward audio); negative = counterclockwise (reverse audio).
   */
  public movePlatterScratch(
    deckId: DeckId,
    deltaAngleRad: number,
    angularVelRadPerSec: number
  ) {
    const ch = this.decks[deckId];
    if (!ch.track || !ch.physics.isTouching) return;

    ch.lastTouchMoveMs = performance.now();
    ch.physics.angleRad += deltaAngleRad;

    const rate = angularVelocityToPlaybackRate(
      angularVelRadPerSec,
      this.scratchSettings.sensitivity
    );
    ch.physics.velocity = rate;

    if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
      if (!ch.scratchActive) {
        this.engageScratchAudio(ch, rate, ch.faderGateOpen ? 1.0 : 0.0);
      } else {
        ch.scratchNode.updateControl({
          rate,
          gate: ch.faderGateOpen ? 1.0 : 0.0,
        });
      }
    } else {
      // Documented HTMLAudioElement fallback if PCM buffer is CORS-blocked
      const dur = Number.isFinite(ch.audio.duration) ? ch.audio.duration : ch.track.duration || 180;
      const dtAudio = (deltaAngleRad / VINYL_NOMINAL_RAD_PER_SEC) * this.scratchSettings.sensitivity;
      const nextPos = Math.max(0, Math.min(Math.max(0, dur - 0.1), ch.scratchPosSec + dtAudio));
      ch.scratchPosSec = nextPos;
      try {
        ch.audio.currentTime = nextPos;
      } catch { }
    }

    this.emitScratchTelemetry(ch);
  }

  /**
   * Called on `pointerup` / `pointercancel` when the user lifts their finger off the platter.
   * Applies realistic vinyl inertia, momentum coasting (including manual backspin whips!), or vinyl stop.
   */
  public endPlatterTouch(deckId: DeckId, releaseAngularVelRadPerSec = 0) {
    const ch = this.decks[deckId];
    if (!ch.track) return;

    ch.physics.isTouching = false;
    const flickRate = angularVelocityToPlaybackRate(
      releaseAngularVelRadPerSec,
      this.scratchSettings.sensitivity
    );

    // Detect fast manual counterclockwise flick -> authentic manual Backspin momentum!
    if (flickRate < -3.2) {
      ch.physics.velocity = Math.max(-9.0, flickRate);
      ch.physics.backspin = {
        active: true,
        remainingSec: Math.min(1.6, 0.45 + Math.abs(flickRate) * 0.11),
        decayRate: 1.8 + (1 - this.scratchSettings.inertia) * 1.6,
      };
    } else if (Math.abs(flickRate) > 0.25) {
      ch.physics.velocity = flickRate;
    }

    if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
      ch.scratchNode.updateControl({
        rate: ch.physics.velocity,
        gate: 1.0,
      });
      ch.faderGateOpen = true;
      this.startScratchLoop();
    } else {
      // HTML fallback resumes immediately at scrubbed position
      this.handOffScratchToNormalPlayback(
        ch,
        this.scratchSettings.releaseBehavior !== 'vinyl-stop' && ch.wasPlayingBeforeScratch
      );
    }

    this.emitScratchTelemetry(ch);
    this.emit();
  }

  /**
   * Razor-sharp DJ Fader Gate toggle (for manual Transform, Chirp, and Flare fader cutting).
   */
  public setDeckFaderGate(deckId: DeckId, open: boolean) {
    const ch = this.decks[deckId];
    ch.faderGateOpen = open;
    if (ch.scratchActive && ch.scratchNode) {
      ch.scratchNode.updateControl({ gate: open ? 1.0 : 0.0 });
    } else if (this.webAudioActive && ch.xfadeGainNode && this.audioCtx) {
      const target = open ? ch.gainApplied : 0;
      ch.xfadeGainNode.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.004);
    }
    this.emitScratchTelemetry(ch);
  }

  /**
   * Sets or jumps (Needle Drop) to a Deck Cue marker.
   */
  public setDeckCuePoint(deckId: DeckId, sec?: number) {
    const ch = this.decks[deckId];
    if (!ch.track) return;
    const pos =
      typeof sec === 'number'
        ? sec
        : ch.scratchActive
          ? ch.scratchPosSec
          : Number.isFinite(ch.audio.currentTime)
            ? ch.audio.currentTime
            : 0;
    ch.cuePointSec = Math.max(0, Math.round(pos * 100) / 100);
    this.emit();
  }

  public needleDropDeck(deckId: DeckId, targetSec?: number) {
    const ch = this.decks[deckId];
    if (!ch.track) return;
    const dest = typeof targetSec === 'number' ? targetSec : ch.cuePointSec;
    const dur = Number.isFinite(ch.audio.duration) && ch.audio.duration > 0 ? ch.audio.duration : ch.track.duration || 180;
    const clamped = Math.max(0, Math.min(Math.max(0, dur - 0.1), dest));

    if (ch.scratchActive && ch.scratchNode) {
      ch.scratchPosSec = clamped;
      ch.scratchNode.updateControl({ positionSec: clamped });
    } else {
      try {
        ch.audio.currentTime = clamped;
      } catch { }
      ch.scratchPosSec = clamped;
    }
    // Visual platter snaps slightly to reflect physical tonearm drop
    ch.physics.angleRad = clamped * VINYL_NOMINAL_RAD_PER_SEC;
    this.emitScratchTelemetry(ch);
    this.emit();
  }

  /**
   * Executes ANY of the 12 real-audio DJ Scratch Techniques on Deck A or Deck B!
   * Uses genuine forward/reverse PCM audio manipulation inside the AudioWorklet (zero prerecorded scratch SFX).
   */
  public triggerScratchTechnique(deckId: DeckId, technique: ScratchTechniqueId): {
    ok: boolean;
    message: string;
  } {
    const ch = this.decks[deckId];
    if (!ch.track) {
      return { ok: false, message: `Load a track onto Deck ${deckId} first to scratch.` };
    }

    this.unlockDecksInUserGesture();

    // Instant Needle Drop to Cue
    if (technique === 'needle-drop') {
      this.needleDropDeck(deckId, ch.cuePointSec);
      return { ok: true, message: `Needle Drop on Deck ${deckId} → ${ch.cuePointSec.toFixed(1)}s` };
    }

    // Instant Vinyl Stop
    if (technique === 'vinyl-stop') {
      ch.physics.reversePlayback = false;
      ch.physics.braking = null;
      ch.physics.backspin = null;
      ch.activeTechnique = null;
      ch.physics.velocity = 0;
      if (ch.scratchActive) {
        this.handOffScratchToNormalPlayback(ch, false);
      } else {
        ch.audio.pause();
        ch.status = 'paused';
        this.emit();
      }
      this.emitScratchTelemetry(ch);
      return { ok: true, message: `Vinyl Stop locked on Deck ${deckId}.` };
    }

    // Continuous Real-Time Reverse Playback toggle (-1.0x backward audio!)
    if (technique === 'reverse') {
      const nextRev = !ch.physics.reversePlayback;
      ch.physics.reversePlayback = nextRev;
      ch.physics.braking = null;
      ch.physics.backspin = null;
      ch.activeTechnique = null;

      if (nextRev) {
        const workletOk = this.engageScratchAudio(ch, -1.0, 1.0);
        ch.physics.velocity = -1.0;
        this.emit();
        return {
          ok: true,
          message: workletOk
            ? `Deck ${deckId} Reverse Playback ON (-1.0x real backward audio).`
            : `Deck ${deckId} Reverse Playback queued (decoding audio buffer...).`,
        };
      } else {
        this.handOffScratchToNormalPlayback(ch, true);
        return { ok: true, message: `Deck ${deckId} restored to Forward Playback.` };
      }
    }

    // Smooth Power-Down Vinyl Brake (1.0x -> 0.0x over configured brakeTimeMs)
    if (technique === 'vinyl-brake') {
      const startVel = ch.scratchActive ? ch.physics.velocity || 1.0 : ch.audio.playbackRate || 1.0;
      ch.physics.reversePlayback = false;
      ch.physics.backspin = null;
      ch.activeTechnique = null;
      this.engageScratchAudio(ch, startVel, 1.0);
      ch.wasPlayingBeforeScratch = false;
      ch.physics.velocity = startVel;
      ch.physics.braking = {
        active: true,
        startVelocity: startVel,
        elapsedMs: 0,
        durationMs: this.scratchSettings.brakeTimeMs,
      };
      this.startScratchLoop();
      this.emit();
      return {
        ok: true,
        message: `Vinyl Brake engaged on Deck ${deckId} (${this.scratchSettings.brakeTimeMs}ms power-down).`,
      };
    }

    // All continuous-latch bidirectional scratch techniques (Baby, Forward, Backward, Chirp, Transform, Flare, Drag, Short/Long Backspin)
    // Pressing an already-active technique RELEASES it cleanly back to normal playback!
    if (ch.activeTechnique && ch.activeTechnique.id === technique) {
      const resumePlay = ch.activeTechnique.wasPlayingBefore;
      ch.activeTechnique = null;
      ch.faderGateOpen = true;
      if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
        ch.scratchNode.updateControl({ rate: resumePlay ? 1.0 : 0, gate: 1.0 });
      }
      this.handOffScratchToNormalPlayback(ch, resumePlay);
      this.emitScratchTelemetry(ch);
      return {
        ok: true,
        message: `Deck ${deckId}: released ${technique.replace(/-/g, ' ')} — normal playback restored.`,
      };
    }

    // Preserve original play state when switching straight from one active technique to another
    const wasPlaying = ch.activeTechnique
      ? ch.activeTechnique.wasPlayingBefore
      : !ch.audio.paused || ch.scratchActive;
    ch.physics.braking = null;
    ch.physics.backspin = null;
    ch.physics.reversePlayback = false;

    const workletOk = this.engageScratchAudio(ch, 0, 1.0);
    ch.wasPlayingBeforeScratch = wasPlaying;

    const dur =
      Number.isFinite(ch.audio.duration) && ch.audio.duration > 1
        ? ch.audio.duration
        : ch.scratchNode?.getDurationSec() || ch.analysis?.duration || ch.track.duration || 60;
    const rawPos = ch.scratchActive ? ch.scratchPosSec : ch.audio.currentTime || 0;
    // Keep anchor slightly away from exact 0.00s boundary so instant backward pulls / backspins always hit real groove audio!
    const anchorPosSec =
      technique === 'backspin-short' || technique === 'backspin-long'
        ? Math.min(Math.max(rawPos, Math.min(4.0, dur * 0.5)), Math.max(0.5, dur - 0.5))
        : Math.min(Math.max(rawPos, Math.min(0.6, dur * 0.25)), Math.max(0.5, dur - 0.5));
    if (anchorPosSec !== rawPos) {
      ch.scratchPosSec = anchorPosSec;
      if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
        ch.scratchNode.updateControl({ positionSec: anchorPosSec });
      }
    }

    ch.activeTechnique = {
      id: technique,
      startedAtMs: performance.now(),
      wasPlayingBefore: wasPlaying,
      anchorPosSec,
    };
    this.startScratchLoop();
    this.emit();

    return {
      ok: true,
      message: workletOk
        ? `Deck ${deckId}: ${technique.replace(/-/g, ' ')} ACTIVE — press again to release.`
        : `Deck ${deckId}: engaging ${technique.replace(/-/g, ' ')} — press again to release.`,
    };
  }

  /**
   * Public self-healing hook: ensures the 60fps vinyl platter spin loop is running whenever
   * either Deck A or Deck B is playing or scratching and the screen is visible.
   */
  public ensurePlatterSpinning() {
    if (typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const a = this.decks.A;
    const b = this.decks.B;
    const anySpinning =
      Boolean(a.track && (!a.audio.paused || a.scratchActive || a.activeTechnique || a.physics.isTouching)) ||
      Boolean(b.track && (!b.audio.paused || b.scratchActive || b.activeTechnique || b.physics.isTouching));
    if (anySpinning && this.scratchRafId === null) {
      this.startScratchLoop();
    }
  }

  /**
   * 60fps requestAnimationFrame loop driving platter visuals, real vinyl physics, and active techniques.
   * Mobile-thermal safe: automatically stops the moment no deck is spinning/scratching or when tab is hidden.
   */
  private startScratchLoop() {
    if (typeof window === 'undefined' || this.scratchRafId !== null) return;
    this.lastScratchRafMs = performance.now();
    const step = (now: number) => {
      const dtSec = Math.max(0.004, Math.min(0.05, (now - this.lastScratchRafMs) / 1000));
      this.lastScratchRafMs = now;

      let keepRunning = false;

      for (const id of ['A', 'B'] as DeckId[]) {
        const ch = this.decks[id];
        if (!ch.track) continue;

        // 1. Active latched real-audio technique (Baby, Forward, Backward, Chirp, Transform, Flare, Drag, Backspins)
        // Loops continuously until the user presses the pad again to release!
        if (ch.activeTechnique) {
          const elapsedSec = (now - ch.activeTechnique.startedAtMs) / 1000;
          const frame = evaluateScratchTechniqueFrame(
            ch.activeTechnique.id,
            elapsedSec,
            this.scratchSettings.scratchSpeed,
            true
          );

          if (frame.done) {
            const resumePlay = ch.activeTechnique.wasPlayingBefore;
            ch.activeTechnique = null;
            ch.faderGateOpen = true;
            if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
              ch.scratchNode.updateControl({ rate: resumePlay ? 1.0 : 0, gate: 1.0 });
            }
            this.handOffScratchToNormalPlayback(ch, resumePlay);
          } else {
            keepRunning = true;
            ch.physics.velocity = frame.velocity;
            ch.faderGateOpen = frame.faderGate > 0.5;
            ch.physics.angleRad += frame.velocity * VINYL_NOMINAL_RAD_PER_SEC * dtSec;

            const dur =
              ch.scratchNode?.getDurationSec() ||
              (Number.isFinite(ch.audio.duration) && ch.audio.duration > 1 ? ch.audio.duration : 0) ||
              ch.analysis?.duration ||
              ch.track.duration ||
              60;

            // Prevent continuous Backspin or edge-positioned scratches from stalling in silence at 0:00 or track end!
            let repositionSec: number | undefined;
            if (
              (ch.activeTechnique.id === 'backspin-short' ||
                ch.activeTechnique.id === 'backspin-long') &&
              ch.scratchPosSec <= 0.4
            ) {
              repositionSec = Math.min(
                Math.max(4.0, ch.activeTechnique.anchorPosSec, dur * 0.65),
                Math.max(0.8, dur - 0.5)
              );
              ch.scratchPosSec = repositionSec;
            } else if (ch.scratchPosSec <= 0.04 || (dur > 2 && ch.scratchPosSec >= dur - 0.04)) {
              repositionSec = Math.min(
                Math.max(0.6, ch.activeTechnique.anchorPosSec),
                Math.max(0.6, dur - 0.6)
              );
              ch.scratchPosSec = repositionSec;
            }

            if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
              ch.scratchNode.updateControl({
                ...(repositionSec !== undefined ? { positionSec: repositionSec } : {}),
                rate: frame.velocity,
                gate: frame.faderGate,
              });
            }
            this.emitScratchTelemetry(ch);
          }
          continue;
        }

        // 2. Finger actively held on platter — damp velocity to 0 if finger holds still for >45ms
        if (ch.physics.isTouching) {
          keepRunning = true;
          if (now - ch.lastTouchMoveMs > 45 && Math.abs(ch.physics.velocity) > 0.005) {
            ch.physics.velocity *= Math.exp(-26 * dtSec);
            if (Math.abs(ch.physics.velocity) < 0.02) ch.physics.velocity = 0;
            if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
              ch.scratchNode.updateControl({
                rate: ch.physics.velocity,
                gate: ch.faderGateOpen ? 1.0 : 0.0,
              });
            }
            this.emitScratchTelemetry(ch);
          }
          continue;
        }

        // 3. Active AudioWorklet Physics (Vinyl Brake, Manual Backspin, Reverse Playback, Inertia Release Coast)
        if (ch.scratchActive) {
          const targetRate = ch.audio.playbackRate || 1.0;
          const phys = stepVinylPhysics(
            ch.physics,
            dtSec,
            this.scratchSettings,
            targetRate,
            ch.wasPlayingBeforeScratch
          );

          if (ch.scratchNode && ch.scratchNode.hasBufferFor(ch.track.id)) {
            ch.scratchNode.updateControl({ rate: phys.velocity, gate: 1.0 });
          }
          this.emitScratchTelemetry(ch);

          if (phys.stopped) {
            this.handOffScratchToNormalPlayback(ch, false);
          } else if (phys.settledToNormalPlayback) {
            this.handOffScratchToNormalPlayback(ch, true);
          } else {
            keepRunning = true;
          }
          continue;
        }

        // 4. Normal HTMLAudioElement playback — keep platter angle synced smoothly to real audio playback!
        if (!ch.audio.paused) {
          keepRunning = true;
          const rate = ch.audio.playbackRate || 1.0;
          ch.physics.velocity = rate;
          ch.physics.angleRad += rate * VINYL_NOMINAL_RAD_PER_SEC * dtSec;
          this.emitScratchTelemetry(ch);
        }
      }

      if (keepRunning && !(typeof document !== 'undefined' && document.hidden)) {
        this.scratchRafId = requestAnimationFrame(step);
      } else {
        this.scratchRafId = null;
      }
    };

    this.scratchRafId = requestAnimationFrame(step);
  }

  private stopScratchLoop() {
    if (this.scratchRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.scratchRafId);
      this.scratchRafId = null;
    }
  }

  // ── Configuration & Mix Modes ─────────────────────────────────────────

  public updateConfig(next: Partial<MixConfiguration>) {
    this.config = { ...this.config, ...next };
    for (const id of ['A', 'B'] as DeckId[]) {
      const ch = this.decks[id];
      setPreservesPitch(ch.audio, !this.config.allowPitchShift);
      this.applyNormalizationToDeck(ch);
    }
    this.recomputeTransitionPlan();
    this.emit();
  }

  public setMode(mode: MixMode) {
    const prevMode = this.config.defaultMode;
    this.config = { ...this.config, defaultMode: mode };

    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];
    const mixing = this.transitionPhase === 'mixing' || this.transitionInFlight;

    if (mode === 'original' && !mixing) {
      this.tempoGlide = null;
      active.audio.playbackRate = 1.0;
      next.audio.playbackRate = 1.0;
      if (Math.abs(this.djFilterAmount) > 0.001) {
        this.djFilterAmount = 0;
        this.applyDjFilter(0);
      }
    }

    this.applyNormalizationToDeck(active);
    this.applyNormalizationToDeck(next);

    const plan = this.recomputeTransitionPlan();

    if (!mixing && next.track && next.audio.paused) {
      if (mode === 'beatsync' && plan?.beatSyncEnabled) {
        setPreservesPitch(next.audio, plan.preservePitch);
        next.audio.playbackRate = plan.targetPlaybackRate;
      } else if (prevMode === 'beatsync' || mode === 'original') {
        next.audio.playbackRate = 1.0;
      }
    }

    this.emit();
  }

  public getConfig(): MixConfiguration {
    return { ...this.config };
  }

  private getNextDeckId(): DeckId {
    return this.activeDeckId === 'A' ? 'B' : 'A';
  }

  private applyNormalizationToDeck(ch: DeckChannel) {
    const linear =
      this.config.normalizationEnabled && this.config.defaultMode !== 'original' && ch.analysis
        ? dbToLinear(ch.analysis.recommendedGainDb || 0)
        : 1.0;

    if (this.webAudioActive && ch.normGainNode && this.audioCtx) {
      ch.normGainNode.gain.setTargetAtTime(linear, this.audioCtx.currentTime, 0.04);
    }
  }

  private applyDeckGainAndEq(ch: DeckChannel, xfadeGain: number, bassEqDb = 0) {
    ch.gainApplied = Math.max(0, Math.min(1.5, xfadeGain));
    ch.bassEqDb = bassEqDb;

    if (this.webAudioActive && ch.xfadeGainNode && ch.bassEqNode && this.audioCtx) {
      const now = this.audioCtx.currentTime;
      ch.xfadeGainNode.gain.setTargetAtTime(ch.gainApplied, now, 0.025);
      ch.bassEqNode.gain.setTargetAtTime(bassEqDb, now, 0.04);
    } else {
      const normScale =
        this.config.normalizationEnabled && this.config.defaultMode !== 'original' && ch.analysis
          ? Math.min(1, dbToLinear(ch.analysis.recommendedGainDb || 0))
          : 1;
      const effectiveVol = this.isMuted
        ? 0
        : Math.max(0, Math.min(1, ch.gainApplied * ch.volume * this.masterVolume * normScale));
      try {
        ch.audio.volume = effectiveVol;
      } catch { }
    }
  }

  public setDjFilter(amount: number) {
    const clamped = Math.max(-1, Math.min(1, Math.round(amount * 100) / 100));
    this.djFilterAmount = clamped;
    this.applyDjFilter(clamped);
    this.emit();
  }

  private applyDjFilter(amount: number) {
    if (!this.webAudioActive || !this.djFilterNode || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    if (Math.abs(amount) < 0.04) {
      this.djFilterNode.type = 'allpass';
      this.djFilterNode.frequency.setTargetAtTime(1000, now, 0.03);
      this.djFilterNode.Q.setTargetAtTime(0.7, now, 0.03);
    } else if (amount < 0) {
      const depth = Math.abs(amount);
      const freq = 14000 * Math.pow(220 / 14000, depth);
      this.djFilterNode.type = 'lowpass';
      this.djFilterNode.frequency.setTargetAtTime(freq, now, 0.03);
      this.djFilterNode.Q.setTargetAtTime(1.4 + depth * 2.4, now, 0.03);
    } else {
      const depth = amount;
      const freq = 60 * Math.pow(3800 / 60, depth);
      this.djFilterNode.type = 'highpass';
      this.djFilterNode.frequency.setTargetAtTime(freq, now, 0.03);
      this.djFilterNode.Q.setTargetAtTime(1.4 + depth * 2.4, now, 0.03);
    }
  }

  // ── Deck Track Loading & Continuous Playback ──────────────────────────

  public async loadTrackOnDeck(
    deckId: DeckId,
    track: DJTrackSource,
    options?: { autoplay?: boolean; seekToSec?: number; manual?: boolean }
  ): Promise<void> {
    const ch = this.decks[deckId];
    if (this.tempoGlide?.deckId === deckId) this.tempoGlide = null;

    // Release any active scratch state on this deck before loading a brand-new record
    if (ch.scratchActive) {
      ch.scratchNode?.disengage();
      ch.scratchActive = false;
    }
    ch.activeTechnique = null;
    ch.physics.braking = null;
    ch.physics.backspin = null;
    ch.physics.reversePlayback = false;
    ch.physics.isTouching = false;
    ch.physics.velocity = 0;
    ch.faderGateOpen = true;
    ch.cuePointSec = 0;
    ch.bufferReady = Boolean(ch.scratchNode?.hasBufferFor(track.id));

    ch.track = track;
    ch.status = 'loading';
    ch.error = null;
    ch.analysis = TrackAnalyzerService.getCached(track.id);
    this.emit();

    try {
      const playableUrl = await resolveAuthorizedPlayableUrl(track);
      if (ch.track?.id !== track.id) return;

      if (ch.loadedSrc !== playableUrl) {
        ch.audio.pause();
        ch.audio.src = playableUrl;
        ch.audio.load();
        ch.loadedSrc = playableUrl;
      }

      setPreservesPitch(ch.audio, !this.config.allowPitchShift);
      ch.audio.playbackRate = 1.0;

      // Kick off PCM DSP analysis in parallel
      void TrackAnalyzerService.analyzeTrack(track, {
        targetLufs: this.config.targetLufs,
        silenceSensitivity: this.config.silenceSensitivity,
      }).then((analysis) => {
        if (ch.track?.id !== track.id) return;
        ch.analysis = analysis;
        if (ch.cuePointSec === 0 && analysis.suggestedCueInSec > 0) {
          ch.cuePointSec = Math.round(analysis.suggestedCueInSec * 100) / 100;
        }
        this.applyNormalizationToDeck(ch);
        this.recomputeTransitionPlan();
        this.emit();
      });

      // Kick off compact 16-bit PCM decode for touchscreen scratching.
      // On mobile/constrained devices, only eagerly buffer the ACTIVE deck (and release standby buffer)
      // so total AudioWorklet RAM stays <= ~10 MB instead of triggering iOS/Android OOM crashes!
      if (this.audioCtx) {
        const mobile = isMobileOrConstrainedDevice();
        if (!mobile || deckId === this.activeDeckId) {
          if (mobile) {
            const other = this.decks[deckId === 'A' ? 'B' : 'A'];
            if (!other.scratchActive && !other.activeTechnique && !other.physics.isTouching) {
              other.scratchNode?.clearBuffer();
              other.bufferReady = false;
            }
          }
          void this.prepareDeckScratchBuffer(deckId, track);
        }
      }

      ch.status = 'ready';

      if (options?.autoplay) {
        this.unlockDecksInUserGesture();
        this.onBeforePlayExternalPause?.();

        const other = this.decks[deckId === 'A' ? 'B' : 'A'];
        if (!options.manual) {
          other.audio.pause();
          if (other.scratchActive) {
            other.scratchNode?.disengage();
            other.scratchActive = false;
          }
          if (other.track) other.status = 'ready';
          this.activeDeckId = deckId;
          this.transitionPhase = 'idle';
          this.transitionProgress = 0;
          this.transitionInFlight = false;
          this.manualCrossfaderOverride = false;
          this.setManualScratchOverrideState(false);
          this.crossfaderPosition = deckId === 'A' ? 0 : 1;
          this.applyDeckGainAndEq(ch, 1, 0);
          this.applyDeckGainAndEq(other, 0, 0);
        } else {
          const desiredGain =
            deckId === 'A'
              ? Math.max(0.5, 1 - this.crossfaderPosition)
              : Math.max(0.5, this.crossfaderPosition);
          if (other.audio.paused && !other.scratchActive) {
            this.activeDeckId = deckId;
            this.crossfaderPosition = deckId === 'A' ? 0 : 1;
            this.applyDeckGainAndEq(ch, 1, 0);
            this.applyDeckGainAndEq(other, 0, 0);
          } else {
            this.applyDeckGainAndEq(ch, desiredGain, 0);
          }
        }

        this.applyNormalizationToDeck(ch);

        const startOffset =
          typeof options.seekToSec === 'number'
            ? options.seekToSec
            : this.config.removeSilenceGaps &&
              this.config.defaultMode !== 'original' &&
              ch.analysis?.activeStartSec
              ? ch.analysis.activeStartSec
              : 0;
        if (startOffset > 0.1) {
          try {
            ch.audio.currentTime = startOffset;
          } catch { }
        }

        await ch.audio.play();
        ch.autoplayUnlocked = true;
        ch.status = 'playing';
        this.consecutiveErrorSkips = 0;
        this.startSchedulerLoop();
        this.startScratchLoop();

        if (this.audioCtx) {
          void this.prepareDeckScratchBuffer(deckId, track);
        }
      }

      this.recomputeTransitionPlan();
      this.emit();
    } catch (err: any) {
      ch.status = 'error';
      ch.error = err?.message || 'Unable to load authorized audio stream';
      this.emit();
    }
  }

  public async manualLoadTrackToDeck(
    deckId: DeckId,
    track: DJTrackSource,
    autoplay = false
  ): Promise<void> {
    if (autoplay) this.unlockDecksInUserGesture();
    await this.loadTrackOnDeck(deckId, track, { autoplay, manual: true });
    this.recomputeTransitionPlan();
    this.emit();
  }

  public async toggleDeckPlay(deckId: DeckId): Promise<void> {
    const ch = this.decks[deckId];
    if (!ch.track) return;
    this.unlockDecksInUserGesture();

    if (ch.scratchActive) {
      this.handOffScratchToNormalPlayback(ch, false);
      return;
    }

    if (!ch.audio.paused) {
      ch.audio.pause();
      ch.status = 'paused';
      if (
        this.decks.A.audio.paused &&
        this.decks.B.audio.paused &&
        !this.decks.A.scratchActive &&
        !this.decks.B.scratchActive
      ) {
        this.userPaused = true;
        this.stopSchedulerLoop();
      }
    } else {
      this.userPaused = false;
      this.onBeforePlayExternalPause?.();
      const other = this.decks[deckId === 'A' ? 'B' : 'A'];
      if (other.audio.paused && !other.scratchActive) {
        this.activeDeckId = deckId;
        this.crossfaderPosition = deckId === 'A' ? 0 : 1;
        this.applyDeckGainAndEq(ch, 1, 0);
        this.applyDeckGainAndEq(other, 0, 0);
      } else if (ch.gainApplied < 0.05) {
        this.crossfaderPosition = 0.5;
        this.manualCrossfaderOverride = true;
        const { outGain: gA, inGain: gB } = computeCrossfadeGains(0.5, this.config.crossfadeCurve);
        this.applyDeckGainAndEq(this.decks.A, gA, this.decks.A.bassEqDb);
        this.applyDeckGainAndEq(this.decks.B, gB, this.decks.B.bassEqDb);
      }
      this.applyNormalizationToDeck(ch);
      await ch.audio.play();
      ch.autoplayUnlocked = true;
      ch.status = 'playing';
      this.startSchedulerLoop();
      this.startScratchLoop();
      if (this.audioCtx) {
        void this.prepareDeckScratchBuffer(deckId, ch.track);
      }
    }
    this.emit();
  }

  public syncDeckBpmToOther(deckId: DeckId): { ok: boolean; rate: number; message: string } {
    const targetDeck = this.decks[deckId];
    const sourceDeck = this.decks[deckId === 'A' ? 'B' : 'A'];
    const targetBpm = targetDeck.analysis?.bpm || targetDeck.track?.bpm;
    const sourceBpm =
      (sourceDeck.analysis?.bpm || sourceDeck.track?.bpm || 0) * (sourceDeck.audio.playbackRate || 1);

    if (!targetBpm || !sourceBpm) {
      return { ok: false, rate: 1, message: 'Load and analyze tracks on both decks to sync BPM.' };
    }

    const rawRate = sourceBpm / targetBpm;
    const maxDelta = this.config.maxTempoAdjustmentPercent / 100;
    const clampedRate = Math.max(1 - maxDelta, Math.min(1 + maxDelta, rawRate));
    setPreservesPitch(targetDeck.audio, !this.config.allowPitchShift);
    targetDeck.audio.playbackRate = Math.round(clampedRate * 1000) / 1000;
    this.emit();

    const pct = Math.round((clampedRate - 1) * 1000) / 10;
    const capped = Math.abs(rawRate - clampedRate) > 0.005;
    return {
      ok: true,
      rate: targetDeck.audio.playbackRate,
      message: capped
        ? `Deck ${deckId} synced as close as safe limit (${pct > 0 ? '+' : ''}${pct}%).`
        : `Deck ${deckId} BPM locked to Deck ${sourceDeck.id} (${Math.round(sourceBpm * 10) / 10} BPM, ${pct > 0 ? '+' : ''}${pct}%).`,
    };
  }

  public async playTrack(track: DJTrackSource, upcomingTrack?: DJTrackSource | null): Promise<void> {
    this.userPaused = false;
    this.unlockDecksInUserGesture();
    const deckId = this.activeDeckId;
    await this.loadTrackOnDeck(deckId, track, { autoplay: true });
    const nextCandidate =
      upcomingTrack && upcomingTrack.id !== track.id
        ? upcomingTrack
        : this.onRequestNextTrack
          ? this.onRequestNextTrack(track.id)
          : null;
    await this.preloadNextTrack(nextCandidate, { allowDuplicateOfActive: false });
  }

  public async preloadNextTrack(
    track: DJTrackSource | null,
    options?: { allowDuplicateOfActive?: boolean }
  ): Promise<void> {
    const nextId = this.getNextDeckId();
    const nextCh = this.decks[nextId];
    const activeCh = this.decks[this.activeDeckId];

    if (
      track &&
      !options?.allowDuplicateOfActive &&
      activeCh.track &&
      track.id === activeCh.track.id
    ) {
      nextCh.audio.pause();
      nextCh.track = null;
      nextCh.analysis = null;
      nextCh.status = 'empty';
      nextCh.loadedSrc = '';
      nextCh.bufferReady = false;
      this.activePlan = null;
      this.transitionPhase = 'idle';
      this.emit();
      return;
    }

    if (!track) {
      nextCh.audio.pause();
      nextCh.track = null;
      nextCh.analysis = null;
      nextCh.status = 'empty';
      nextCh.loadedSrc = '';
      nextCh.bufferReady = false;
      this.activePlan = null;
      this.transitionPhase = 'idle';
      this.emit();
      return;
    }

    if (nextCh.track?.id === track.id && nextCh.status !== 'empty' && nextCh.status !== 'error') {
      this.recomputeTransitionPlan();
      this.emit();
      return;
    }

    this.transitionPhase = 'preparing';
    this.emit();
    await this.loadTrackOnDeck(nextId, track, { autoplay: false });
  }

  private getEffectiveAnalysis(ch: DeckChannel): TrackAudioAnalysis | null {
    if (!ch.track) return null;
    if (ch.analysis) return ch.analysis;
    const liveDur =
      Number.isFinite(ch.audio.duration) && ch.audio.duration > 2
        ? ch.audio.duration
        : ch.track.duration || 180;
    return buildFallbackAnalysis(
      { ...ch.track, duration: liveDur },
      hashAudioReference(ch.track.id, ch.track.audioUrl)
    );
  }

  public recomputeTransitionPlan(): TransitionPlan | null {
    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];
    if (!active.track || !next.track) {
      this.activePlan = null;
      if (this.transitionPhase !== 'mixing') {
        this.transitionPhase = 'idle';
      }
      return null;
    }

    const activeAnalysis = this.getEffectiveAnalysis(active);
    const nextAnalysis = this.getEffectiveAnalysis(next);
    if (!activeAnalysis || !nextAnalysis) return null;

    const realDurA =
      Number.isFinite(active.audio.duration) && active.audio.duration > 4
        ? active.audio.duration
        : activeAnalysis.duration || active.track.duration || 180;
    const realDurB =
      Number.isFinite(next.audio.duration) && next.audio.duration > 4
        ? next.audio.duration
        : nextAnalysis.duration || next.track.duration || 180;

    const syncedA: TrackAudioAnalysis = {
      ...activeAnalysis,
      duration: realDurA,
      activeEndSec: Math.min(realDurA, activeAnalysis.activeEndSec || realDurA),
    };
    const syncedB: TrackAudioAnalysis = {
      ...nextAnalysis,
      duration: realDurB,
      activeEndSec: Math.min(realDurB, nextAnalysis.activeEndSec || realDurB),
    };

    const plan = planTransition({
      fromTrack: { ...active.track, duration: realDurA },
      toTrack: { ...next.track, duration: realDurB },
      fromAnalysis: syncedA,
      toAnalysis: syncedB,
      config: this.config,
    });
    this.activePlan = plan;
    if (this.transitionPhase !== 'mixing') {
      this.transitionPhase = 'armed';
    }
    return plan;
  }

  public async triggerTransitionNow(): Promise<void> {
    const active = this.decks[this.activeDeckId];
    const nextId = this.getNextDeckId();
    const next = this.decks[nextId];
    if (!active.track || !next.track) return;
    if (this.transitionPhase === 'mixing' || this.transitionInFlight) return;

    this.unlockDecksInUserGesture(nextId);

    // If standby deck previously encountered a load blip, clear src so beginTransition reloads it cleanly
    if (next.status === 'error' || next.audio.error) {
      next.loadedSrc = '';
      next.error = null;
      next.status = 'ready';
    }

    this.setManualScratchOverrideState(false);
    this.recomputeTransitionPlan();
    await this.beginTransition(true);
  }

  private async beginTransition(manualTrigger = false): Promise<void> {
    if (this.transitionInFlight || this.transitionPhase === 'mixing') return;
    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];
    if (!active.track || !next.track) return;

    // Respect active manual scratching (unless user explicitly tapped "Mix Now")
    if (!manualTrigger && this.manualScratchOverride) return;

    this.transitionInFlight = true;
    try {
      this.ensureWebAudioGraph();
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume().catch(() => { });
      }

      const plan = this.activePlan || this.recomputeTransitionPlan();

      if (!plan || (plan.transitionDurationSec <= 0.05 && !manualTrigger)) {
        await this.completeTransitionImmediate();
        return;
      }

      const effectivePlan: TransitionPlan =
        plan.transitionDurationSec <= 0.05 && manualTrigger
          ? { ...plan, transitionDurationSec: 4, transitionType: 'outro-to-intro' }
          : plan;

      this.activePlan = effectivePlan;
      this.transitionPhase = 'mixing';
      this.transitionProgress = 0;
      this.transitionStartedAtMs = Date.now();
      this.manualCrossfaderOverride = false;

      if (active.audio.paused && !active.scratchActive) {
        await active.audio.play().catch(() => { });
      }

      if (!next.loadedSrc || next.audio.error) {
        const playableUrl = await resolveAuthorizedPlayableUrl(next.track);
        next.audio.src = playableUrl;
        next.audio.load();
        next.loadedSrc = playableUrl;
      }

      setPreservesPitch(next.audio, effectivePlan.preservePitch);
      const startRate = effectivePlan.beatSyncEnabled ? effectivePlan.targetPlaybackRate : 1.0;
      this.transitionInitialRateB = startRate;
      next.audio.playbackRate = startRate;

      let cueStart = effectivePlan.cueInSec || 0;
      if (effectivePlan.beatSyncEnabled && active.analysis?.bpm && next.analysis?.bpm) {
        const beatPeriodA = 60 / active.analysis.bpm;
        const offsetA = active.analysis.beatOffsetSec || 0;
        const curPosA = active.audio.currentTime || 0;
        const phaseInBeatA = (((curPosA - offsetA) % beatPeriodA) + beatPeriodA) % beatPeriodA;
        const beatPeriodB = 60 / next.analysis.bpm;
        const phaseOffsetB = (phaseInBeatA / beatPeriodA) * beatPeriodB;
        if (Number.isFinite(phaseOffsetB) && phaseOffsetB >= 0 && phaseOffsetB < beatPeriodB) {
          cueStart = Math.max(0, cueStart + phaseOffsetB * 0.5);
        }
      }

      this.applyNormalizationToDeck(next);
      this.applyDeckGainAndEq(next, 0.001, effectivePlan.eqSweepEnabled ? -10 : 0);

      // Ensure deck is unmuted and mark transitioning BEFORE awaiting play() so nothing can pause it
      next.audio.muted = false;
      next.status = 'transitioning';
      active.status = 'transitioning';
      await next.audio.play();
      next.autoplayUnlocked = true;
      if (cueStart > 0.15) {
        try {
          next.audio.currentTime = Math.max(0, cueStart);
        } catch { }
      }
      this.consecutiveErrorSkips = 0;
      this.startSchedulerLoop();
      this.startScratchLoop();

      reportClientAiMetric({
        name: `djchancemix:transition:${effectivePlan.transitionType}`,
        runType: 'agent',
        provider: 'chancetek-agent',
        model: 'djchancemix-automix-v1',
        category: 'agentic_agent',
        feature: 'djchancemix-transition',
        input: {
          fromTrack: active.track.title,
          toTrack: next.track.title,
          mode: effectivePlan.mode,
          manualTrigger,
        },
        output: {
          compatibilityScore: effectivePlan.compatibilityScore,
          confidence: effectivePlan.confidence,
          transitionType: effectivePlan.transitionType,
          beatSyncEnabled: effectivePlan.beatSyncEnabled,
          tempoAdjustmentPercent: effectivePlan.tempoAdjustmentPercent,
          harmonicRelation: effectivePlan.harmonicRelation,
          transitionDurationSec: effectivePlan.transitionDurationSec,
          eqSweepEnabled: effectivePlan.eqSweepEnabled,
        },
        tags: ['djchancemix', effectivePlan.mode, effectivePlan.transitionType],
      });

      this.emit();
    } catch (err) {
      console.warn('[DJChanceMix] Transition launch recovered via direct handover:', err);
      this.transitionPhase = 'idle';
      this.transitionInFlight = false;
      await this.completeTransitionImmediate();
    }
  }

  private finishTransition() {
    const oldActive = this.decks[this.activeDeckId];
    const newActiveId = this.getNextDeckId();
    const newActive = this.decks[newActiveId];

    oldActive.audio.pause();
    oldActive.audio.playbackRate = 1.0;
    this.applyDeckGainAndEq(oldActive, 0, 0);
    oldActive.status = oldActive.track ? 'ready' : 'empty';

    const plannedLock = this.activePlan;
    const lockedRate = newActive.audio.playbackRate || 1;
    if (
      plannedLock?.mode === 'beatsync' &&
      plannedLock.beatSyncEnabled &&
      Math.abs(lockedRate - 1) > 0.002
    ) {
      this.tempoGlide = {
        deckId: newActiveId,
        fromRate: lockedRate,
        startedAtMs: Date.now(),
        durationMs: 16000,
      };
    } else {
      this.tempoGlide = null;
      newActive.audio.playbackRate = 1.0;
    }
    this.applyDeckGainAndEq(newActive, 1, 0);
    newActive.status = 'playing';

    this.activeDeckId = newActiveId;
    this.crossfaderPosition = newActiveId === 'A' ? 0 : 1;
    this.transitionPhase = 'idle';
    this.transitionProgress = 0;
    this.transitionInFlight = false;
    this.activePlan = null;

    const promotedTrack = newActive.track;
    if (promotedTrack) {
      this.onTrackAdvanced?.(promotedTrack);
    }

    if (this.onRequestNextTrack) {
      const upcoming = this.onRequestNextTrack(promotedTrack?.id);
      void this.preloadNextTrack(upcoming, { allowDuplicateOfActive: false });
    }

    this.emit();
  }

  /**
   * Bulletproof immediate track handover.
   * If Deck B ever hits an autoplay lock on a strict mobile browser, hot-swaps seamlessly onto
   * the ALREADY-UNLOCKED active deck element so continuous playback NEVER stops after 1 song!
   */
  private async completeTransitionImmediate() {
    const oldActiveId = this.activeDeckId;
    const oldActive = this.decks[oldActiveId];
    const newActiveId = this.getNextDeckId();
    const newActive = this.decks[newActiveId];
    const targetTrack = newActive.track;

    if (!targetTrack) {
      this.transitionInFlight = false;
      return;
    }

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => { });
    }

    oldActive.audio.pause();
    oldActive.audio.playbackRate = 1.0;
    this.applyDeckGainAndEq(oldActive, 0, 0);
    oldActive.status = 'ready';
    this.tempoGlide = null;

    this.transitionPhase = 'idle';
    this.transitionProgress = 0;
    this.transitionInFlight = false;
    this.activePlan = null;

    if (!newActive.loadedSrc) {
      try {
        const url = await resolveAuthorizedPlayableUrl(targetTrack);
        newActive.audio.src = url;
        newActive.audio.load();
        newActive.loadedSrc = url;
      } catch { }
    }

    newActive.audio.playbackRate = 1.0;
    newActive.audio.muted = false;
    this.applyNormalizationToDeck(newActive);
    this.applyDeckGainAndEq(newActive, 1, 0);

    let playedOnNewDeck = false;
    try {
      newActive.status = 'playing';
      await newActive.audio.play();
      newActive.autoplayUnlocked = true;
      const startSeek =
        this.config.removeSilenceGaps &&
          this.config.defaultMode !== 'original' &&
          newActive.analysis?.activeStartSec
          ? newActive.analysis.activeStartSec
          : 0;
      if (startSeek > 0.15) {
        try {
          newActive.audio.currentTime = startSeek;
        } catch { }
      }
      playedOnNewDeck = true;
    } catch (playErr) {
      console.warn('[DJChanceMix] Standby deck play blocked — hot-swapping onto unlocked active deck:', playErr);
    }

    if (playedOnNewDeck) {
      this.activeDeckId = newActiveId;
      this.crossfaderPosition = newActiveId === 'A' ? 0 : 1;
      newActive.status = 'playing';
      this.consecutiveErrorSkips = 0;
      this.startSchedulerLoop();
      this.startScratchLoop();

      this.onTrackAdvanced?.(targetTrack);
      if (this.onRequestNextTrack) {
        void this.preloadNextTrack(this.onRequestNextTrack(targetTrack.id), {
          allowDuplicateOfActive: false,
        });
      }
      this.emit();
      return;
    }

    // RESCUE PATH: Play the next track directly on the ALREADY-UNLOCKED oldActive HTMLAudioElement!
    try {
      const rescueUrl = newActive.loadedSrc || (await resolveAuthorizedPlayableUrl(targetTrack));
      oldActive.track = targetTrack;
      oldActive.analysis = newActive.analysis;
      oldActive.loadedSrc = rescueUrl;
      oldActive.audio.src = rescueUrl;
      oldActive.audio.load();
      oldActive.audio.playbackRate = 1.0;
      this.applyNormalizationToDeck(oldActive);
      this.applyDeckGainAndEq(oldActive, 1, 0);
      this.applyDeckGainAndEq(newActive, 0, 0);
      this.activeDeckId = oldActiveId;
      this.crossfaderPosition = oldActiveId === 'A' ? 0 : 1;

      await oldActive.audio.play();
      oldActive.status = 'playing';
      this.consecutiveErrorSkips = 0;
      this.startSchedulerLoop();
      this.startScratchLoop();

      if (this.audioCtx) {
        void this.prepareDeckScratchBuffer(oldActiveId, targetTrack);
      }

      this.onTrackAdvanced?.(targetTrack);
      if (this.onRequestNextTrack) {
        const following = this.onRequestNextTrack(targetTrack.id);
        void this.preloadNextTrack(following, { allowDuplicateOfActive: false });
      }
      this.emit();
    } catch (rescueErr) {
      console.warn('[DJChanceMix] Rescue playback failed, advancing to subsequent track:', rescueErr);
      if (this.consecutiveErrorSkips < 4 && this.onRequestNextTrack) {
        this.consecutiveErrorSkips++;
        const nextAfter = this.onRequestNextTrack(targetTrack.id);
        if (nextAfter && nextAfter.id !== targetTrack.id) {
          void this.playTrack(nextAfter);
          return;
        }
      }
      this.emit();
    }
  }

  private handleDeckEnded(deckId: DeckId) {
    if (deckId !== this.activeDeckId) return;
    const ch = this.decks[deckId];
    if (ch.scratchActive) return;

    if (this.transitionPhase === 'mixing') {
      this.finishTransition();
      return;
    }
    const next = this.decks[this.getNextDeckId()];
    if (next.track) {
      void this.completeTransitionImmediate();
    } else if (this.onRequestNextTrack) {
      const upcoming = this.onRequestNextTrack(ch.track?.id);
      if (upcoming) {
        void this.playTrack(upcoming);
      } else {
        ch.status = 'paused';
        this.userPaused = true;
        this.stopSchedulerLoop();
        this.stopScratchLoop();
        this.emit();
        this.onQueueCompleted?.(ch.track);
      }
    } else {
      ch.status = 'paused';
      this.userPaused = true;
      this.stopSchedulerLoop();
      this.stopScratchLoop();
      this.emit();
      this.onQueueCompleted?.(ch.track);
    }
  }

  private handleDeckError(deckId: DeckId) {
    const ch = this.decks[deckId];
    if (!ch.track) return;
    const failedTrackId = ch.track.id;
    ch.status = 'error';
    ch.error = 'Playback interrupted — advancing to next track cleanly.';

    if (this.consecutiveErrorSkips >= 5) {
      this.emit();
      return;
    }
    this.consecutiveErrorSkips++;

    if (deckId === this.activeDeckId) {
      const next = this.decks[this.getNextDeckId()];
      if (next.track && next.status !== 'error') {
        void this.completeTransitionImmediate();
      } else if (this.onRequestNextTrack) {
        const upcoming = this.onRequestNextTrack(failedTrackId);
        if (upcoming && upcoming.id !== failedTrackId) {
          void this.playTrack(upcoming);
        }
      }
    } else if (this.onRequestNextTrack) {
      // Standby deck failed to load: immediately preload the next healthy track so continuous mixing never stalls!
      const replacement = this.onRequestNextTrack(failedTrackId);
      if (replacement && replacement.id !== failedTrackId && replacement.id !== this.decks[this.activeDeckId].track?.id) {
        void this.preloadNextTrack(replacement, { allowDuplicateOfActive: false });
      }
    }
    this.emit();
  }

  private startSchedulerLoop() {
    if (this.tickInterval) return;
    const intervalMs = isMobileOrConstrainedDevice() ? 120 : 65;
    this.tickInterval = setInterval(() => this.onTick(), intervalMs);
  }

  private stopSchedulerLoop() {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  /**
   * Monitors whether the active deck has reached `mixOutSec` (called from BOTH `setInterval` and `timeupdate`!).
   */
  private checkAutoTransitionTrigger() {
    if (this.manualScratchOverride) return;
    if (this.config.defaultMode === 'original') return;
    if (this.transitionInFlight || this.transitionPhase === 'mixing') return;

    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];
    if (!active.track || active.audio.paused || active.scratchActive) return;

    // Ensure a distinct next track is preloaded if queue has more songs
    if (!next.track && this.onRequestNextTrack) {
      const upcoming = this.onRequestNextTrack(active.track.id);
      if (upcoming) {
        void this.preloadNextTrack(upcoming, { allowDuplicateOfActive: false });
      }
      return;
    }

    if (!next.track || next.status === 'error') return;

    const curTime = active.audio.currentTime || 0;
    const dur =
      Number.isFinite(active.audio.duration) && active.audio.duration > 4
        ? active.audio.duration
        : active.analysis?.duration || active.track.duration || 0;

    if (dur <= 6) return;

    const plan = this.activePlan || this.recomputeTransitionPlan();
    if (plan && plan.transitionDurationSec > 0.1) {
      const triggerTime = Math.max(
        2,
        Math.min(dur - Math.min(plan.transitionDurationSec, dur * 0.3), plan.mixOutSec)
      );
      if (curTime >= triggerTime) {
        void this.beginTransition(false);
      }
    }
  }

  private onTick() {
    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];

    const isAnyPlaying =
      !active.audio.paused || !next.audio.paused || active.scratchActive || next.scratchActive;
    if (!isAnyPlaying) {
      this.stopSchedulerLoop();
      this.emit();
      return;
    }

    // Self-healing spin guard: never let vinyl platters sit frozen while audio is actively playing!
    if (this.scratchRafId === null && !(typeof document !== 'undefined' && document.hidden)) {
      this.startScratchLoop();
    }

    // 0. Post-BeatSync tempo glide back to natural 1.0x
    if (this.tempoGlide) {
      const glideDeck = this.decks[this.tempoGlide.deckId];
      const p = Math.min(1, (Date.now() - this.tempoGlide.startedAtMs) / this.tempoGlide.durationMs);
      const rate = this.tempoGlide.fromRate + (1 - this.tempoGlide.fromRate) * p;
      glideDeck.audio.playbackRate = Math.round(rate * 10000) / 10000;
      if (p >= 1 || this.transitionPhase === 'mixing') {
        if (this.transitionPhase !== 'mixing') glideDeck.audio.playbackRate = 1.0;
        this.tempoGlide = null;
      }
    }

    // 1. Active transition execution
    if (this.transitionPhase === 'mixing' && this.activePlan) {
      const elapsedSec = (Date.now() - this.transitionStartedAtMs) / 1000;
      const dur = Math.max(0.5, this.activePlan.transitionDurationSec);
      const progress = Math.min(1, elapsedSec / dur);
      this.transitionProgress = progress;

      if (!this.manualCrossfaderOverride) {
        this.crossfaderPosition = this.activeDeckId === 'A' ? progress : 1 - progress;
      }

      const lufsDelta =
        (next.analysis?.integratedLufs ?? -14) - (active.analysis?.integratedLufs ?? -14);
      const { outGain, inGain } = computeCrossfadeGains(
        progress,
        this.activePlan.crossfadeCurve,
        lufsDelta
      );

      let outBassDb = 0;
      let inBassDb = 0;
      if (this.activePlan.eqSweepEnabled) {
        if (progress < 0.5) {
          outBassDb = -progress * 8;
          inBassDb = -10 + progress * 12;
        } else {
          outBassDb = -4 - (progress - 0.5) * 16;
          inBassDb = -4 + (progress - 0.5) * 8;
        }
      }

      this.applyDeckGainAndEq(active, outGain, outBassDb);
      this.applyDeckGainAndEq(next, inGain, inBassDb);

      if (this.activePlan.beatSyncEnabled && this.activePlan.mode !== 'beatsync' && progress > 0.55) {
        const rampP = (progress - 0.55) / 0.45;
        const rate = this.transitionInitialRateB + (1.0 - this.transitionInitialRateB) * rampP;
        next.audio.playbackRate = Math.round(rate * 10000) / 10000;
      }

      if (progress >= 1 || active.audio.ended) {
        this.finishTransition();
        return;
      }

      const mixNow = Date.now();
      const mixEmitMs = isMobileOrConstrainedDevice() ? 150 : 80;
      if (mixNow - this.lastTickEmitMs >= mixEmitMs) {
        this.lastTickEmitMs = mixNow;
        this.emit();
      }
      return;
    }

    // 2. Armed transition monitor
    this.checkAutoTransitionTrigger();

    const now = Date.now();
    const emitIntervalMs = isMobileOrConstrainedDevice() ? 250 : 110;
    if (now - this.lastTickEmitMs >= emitIntervalMs) {
      this.lastTickEmitMs = now;
      this.emit();
    }
  }

  // ── Manual Transport & Mixer Controls ────────────────────────────────

  public async togglePlay(): Promise<void> {
    const active = this.decks[this.activeDeckId];
    const next = this.decks[this.getNextDeckId()];
    if (!active.track) return;

    this.unlockDecksInUserGesture();

    if (active.scratchActive) {
      this.handOffScratchToNormalPlayback(active, false);
      return;
    }

    if (!active.audio.paused) {
      this.userPaused = true;
      active.audio.pause();
      active.status = 'paused';
      if (this.transitionPhase === 'mixing') {
        next.audio.pause();
        next.status = 'paused';
      }
      this.stopSchedulerLoop();
    } else {
      this.userPaused = false;
      this.onBeforePlayExternalPause?.();
      await active.audio.play();
      active.autoplayUnlocked = true;
      active.status = this.transitionPhase === 'mixing' ? 'transitioning' : 'playing';
      if (this.transitionPhase === 'mixing' && next.track) {
        await next.audio.play().catch(() => { });
        next.status = 'transitioning';
      }
      this.startSchedulerLoop();
      this.startScratchLoop();
      if (this.audioCtx) {
        const mobile = isMobileOrConstrainedDevice();
        void this.prepareDeckScratchBuffer(this.activeDeckId, active.track);
        if (!mobile && next.track) {
          void this.prepareDeckScratchBuffer(this.getNextDeckId(), next.track);
        }
      }
    }
    this.emit();
  }

  public pauseAll(): void {
    this.userPaused = true;
    for (const id of ['A', 'B'] as DeckId[]) {
      const ch = this.decks[id];
      if (ch.scratchActive) {
        ch.scratchNode?.disengage();
        ch.scratchActive = false;
      }
      ch.activeTechnique = null;
      ch.physics.reversePlayback = false;
      ch.audio.pause();
      if (ch.track && (ch.status === 'playing' || ch.status === 'transitioning')) {
        ch.status = 'paused';
      }
    }
    this.setManualScratchOverrideState(false);
    this.stopSchedulerLoop();
    this.stopScratchLoop();
    this.emit();
  }

  public clearAllDecks(): void {
    this.pauseAll();
    for (const id of ['A', 'B'] as DeckId[]) {
      const ch = this.decks[id];
      ch.audio.removeAttribute('src');
      try {
        ch.audio.load();
      } catch { }
      ch.track = null;
      ch.analysis = null;
      ch.loadedSrc = '';
      ch.status = 'empty';
      ch.error = null;
      ch.bufferReady = false;
      ch.scratchPosSec = 0;
    }
    this.activePlan = null;
    this.transitionPhase = 'idle';
    this.transitionProgress = 0;
    this.transitionInFlight = false;
    this.emit();
  }

  public seekDeck(deckId: DeckId, seconds: number) {
    const ch = this.decks[deckId];
    if (!ch.track) return;
    const dur = Number.isFinite(ch.audio.duration) ? ch.audio.duration : ch.track.duration || 0;
    const clamped = Math.max(0, Math.min(dur > 0 ? dur - 0.1 : seconds, seconds));
    if (ch.scratchActive && ch.scratchNode) {
      ch.scratchPosSec = clamped;
      ch.scratchNode.updateControl({ positionSec: clamped });
    } else {
      try {
        ch.audio.currentTime = clamped;
      } catch { }
      ch.scratchPosSec = clamped;
    }
    this.emit();
  }

  public setDeckTempoRate(deckId: DeckId, rate: number) {
    const ch = this.decks[deckId];
    if (this.tempoGlide?.deckId === deckId) this.tempoGlide = null;
    const maxDelta = this.config.maxTempoAdjustmentPercent / 100;
    const clamped = Math.max(1 - maxDelta, Math.min(1 + maxDelta, rate));
    setPreservesPitch(ch.audio, !this.config.allowPitchShift);
    ch.audio.playbackRate = Math.round(clamped * 1000) / 1000;
    this.syncDeckEchoDSP(ch);
    this.emit();
  }

  // ── Per-Deck Beat-Synced Echo FX Controls ────────────────────────────

  private syncDeckEchoDSP(ch: DeckChannel, overrideSendGain?: number) {
    const baseBpm = ch.analysis?.bpm || ch.track?.bpm || 120;
    const rate = Number.isFinite(ch.audio?.playbackRate) ? Math.abs(ch.audio.playbackRate) : 1;
    const delaySec = computeEchoDelaySec(baseBpm * (rate || 1), ch.echo.beatDivision);
    ch.echo.delayMs = Math.round(delaySec * 1000);
    ch.echo.wet = Math.max(0, Math.min(1, ch.echo.wet));
    ch.echo.feedback = Math.max(0.08, Math.min(0.85, ch.echo.feedback));

    if (!this.webAudioActive || !this.audioCtx) return;
    const now = this.audioCtx.currentTime;
    if (ch.echoDelayNode) {
      ch.echoDelayNode.delayTime.setTargetAtTime(delaySec, now, 0.03);
    }
    if (ch.echoFeedbackGainNode) {
      ch.echoFeedbackGainNode.gain.setTargetAtTime(ch.echo.feedback, now, 0.025);
    }
    if (ch.echoSendGainNode) {
      const targetSend =
        overrideSendGain !== undefined
          ? overrideSendGain
          : ch.echo.enabled
            ? ch.echo.wet
            : 0;
      ch.echoSendGainNode.gain.setTargetAtTime(targetSend, now, 0.02);
    }
  }

  public setDeckEchoEnabled(deckId: DeckId, enabled: boolean) {
    const ch = this.decks[deckId];
    this.ensureWebAudioGraph();
    if (ch.echoOutTimer) {
      clearTimeout(ch.echoOutTimer);
      ch.echoOutTimer = null;
    }
    ch.echo.enabled = enabled;
    ch.echo.echoOutActive = false;
    this.syncDeckEchoDSP(ch);
    this.emit();
  }

  public setDeckEchoOptions(
    deckId: DeckId,
    partial: Partial<Pick<DeckEchoState, 'beatDivision' | 'wet' | 'feedback'>>
  ) {
    const ch = this.decks[deckId];
    this.ensureWebAudioGraph();
    if (partial.beatDivision) ch.echo.beatDivision = partial.beatDivision;
    if (partial.wet !== undefined) ch.echo.wet = Math.max(0, Math.min(1, partial.wet));
    if (partial.feedback !== undefined) {
      ch.echo.feedback = Math.max(0.08, Math.min(0.85, partial.feedback));
    }
    this.syncDeckEchoDSP(ch);
    this.emit();
  }

  /**
   * Pro DJ 1-Tap Post-Fader Echo Out:
   * Feeds a crisp beat-synced slice into the deck's delay line, then pauses the dry deck so
   * warm club echoes ring out over the room / opposing turntable!
   */
  public triggerDeckEchoOut(deckId: DeckId): { ok: boolean; message: string } {
    const ch = this.decks[deckId];
    if (!ch.track) return { ok: false, message: `Load a track on Deck ${deckId} first.` };
    this.ensureWebAudioGraph();
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => { });
    }

    if (ch.echoOutTimer) {
      clearTimeout(ch.echoOutTimer);
      ch.echoOutTimer = null;
    }

    // If Echo Out is already active, cancel cleanly and restore deck echo to ready
    if (ch.echo.echoOutActive) {
      ch.echo.echoOutActive = false;
      this.syncDeckEchoDSP(ch);
      this.emit();
      return { ok: true, message: `Deck ${deckId} Echo Out cleared.` };
    }

    ch.echo.enabled = true;
    ch.echo.echoOutActive = true;
    if (ch.echo.wet < 0.65) ch.echo.wet = 0.7;
    if (ch.echo.feedback < 0.62) ch.echo.feedback = 0.68;
    // Feed active audio into the delay line immediately
    this.syncDeckEchoDSP(ch, ch.echo.wet);
    this.emit();

    // After capturing 160ms of audio into the delay tail, mute/pause dry source so echoes ring out cleanly!
    ch.echoOutTimer = setTimeout(() => {
      if (ch.scratchActive) {
        ch.scratchNode?.disengage();
        ch.scratchActive = false;
      }
      if (!ch.audio.paused) {
        ch.audio.pause();
        ch.status = 'paused';
      }
      // Close send smoothly so ONLY existing feedback echoes decay naturally
      this.syncDeckEchoDSP(ch, 0);
      this.emit();

      ch.echoOutTimer = setTimeout(() => {
        ch.echo.echoOutActive = false;
        this.syncDeckEchoDSP(ch);
        this.emit();
        ch.echoOutTimer = null;
      }, 3000);
    }, 160);

    return {
      ok: true,
      message: `Deck ${deckId} Echo Out (${ch.echo.beatDivision} · ${ch.echo.delayMs}ms) ringing out!`,
    };
  }

  public setDeckVolume(deckId: DeckId, volume: number) {
    const ch = this.decks[deckId];
    ch.volume = Math.max(0, Math.min(1, volume));
    if (this.webAudioActive && ch.trimGainNode && this.audioCtx) {
      ch.trimGainNode.gain.setTargetAtTime(ch.volume, this.audioCtx.currentTime, 0.02);
    } else {
      this.applyDeckGainAndEq(ch, ch.gainApplied, ch.bassEqDb);
    }
    this.emit();
  }

  public setMasterVolume(vol: number) {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterVolume > 0) this.isMuted = false;
    if (this.webAudioActive && this.masterGainNode && this.audioCtx) {
      this.masterGainNode.gain.setTargetAtTime(
        this.isMuted ? 0 : this.masterVolume,
        this.audioCtx.currentTime,
        0.02
      );
    } else {
      this.applyDeckGainAndEq(this.decks.A, this.decks.A.gainApplied, this.decks.A.bassEqDb);
      this.applyDeckGainAndEq(this.decks.B, this.decks.B.gainApplied, this.decks.B.bassEqDb);
    }
    this.emit();
  }

  public toggleMute() {
    this.isMuted = !this.isMuted;
    if (this.webAudioActive && this.masterGainNode && this.audioCtx) {
      this.masterGainNode.gain.setTargetAtTime(
        this.isMuted ? 0 : this.masterVolume,
        this.audioCtx.currentTime,
        0.02
      );
    } else {
      this.applyDeckGainAndEq(this.decks.A, this.decks.A.gainApplied, this.decks.A.bassEqDb);
      this.applyDeckGainAndEq(this.decks.B, this.decks.B.gainApplied, this.decks.B.bassEqDb);
    }
    this.emit();
  }

  public setCrossfader(pos: number) {
    const clamped = Math.max(0, Math.min(1, pos));
    this.crossfaderPosition = clamped;
    this.manualCrossfaderOverride = true;

    const { outGain: gainA, inGain: gainB } = computeCrossfadeGains(clamped, this.config.crossfadeCurve);
    this.applyDeckGainAndEq(this.decks.A, gainA, this.decks.A.bassEqDb);
    this.applyDeckGainAndEq(this.decks.B, gainB, this.decks.B.bassEqDb);

    if (clamped > 0.08 && this.decks.B.track && this.decks.B.audio.paused && !this.decks.B.scratchActive && !this.decks.A.audio.paused) {
      void this.decks.B.audio.play().catch(() => { });
      this.decks.B.status = 'playing';
    } else if (clamped < 0.92 && this.decks.A.track && this.decks.A.audio.paused && !this.decks.A.scratchActive && !this.decks.B.audio.paused) {
      void this.decks.A.audio.play().catch(() => { });
      this.decks.A.status = 'playing';
    }

    this.emit();
  }

  public dispose() {
    this.stopSchedulerLoop();
    this.stopScratchLoop();
    this.decks.A.scratchNode?.dispose();
    this.decks.B.scratchNode?.dispose();
    this.decks.A.audio.pause();
    this.decks.B.audio.pause();
    this.setManualScratchOverrideState(false);
    this.listeners.clear();
    this.scratchTelemetryListeners.clear();
  }

  // ── Snapshot Computation ─────────────────────────────────────────────

  private computeLiveMeters(): { vu: number; spectrum: number[] } {
    if (
      !this.webAudioActive ||
      !this.analyserNode ||
      !this.analyserTimeData ||
      !this.analyserFreqData ||
      (typeof document !== 'undefined' && document.hidden)
    ) {
      return { vu: 0, spectrum: ZERO_SPECTRUM };
    }

    try {
      this.analyserNode.getByteTimeDomainData(this.analyserTimeData);
      let sumSq = 0;
      for (let i = 0; i < this.analyserTimeData.length; i++) {
        const v = (this.analyserTimeData[i] - 128) / 128;
        sumSq += v * v;
      }
      const vu = Math.min(1, Math.round(Math.sqrt(sumSq / this.analyserTimeData.length) * 2.6 * 100) / 100);

      this.analyserNode.getByteFrequencyData(this.analyserFreqData);
      const binCount = this.analyserFreqData.length;
      const bands = new Array<number>(16).fill(0);
      const usableBins = Math.max(16, Math.floor(binCount * 0.72));
      const step = Math.max(1, Math.floor(usableBins / 16));
      for (let b = 0; b < 16; b++) {
        let sum = 0;
        for (let j = 0; j < step; j++) {
          sum += this.analyserFreqData[Math.min(binCount - 1, b * step + j)];
        }
        bands[b] = Math.min(1, Math.round((sum / (step * 255)) * 100) / 100);
      }

      return { vu, spectrum: bands };
    } catch {
      return { vu: 0, spectrum: ZERO_SPECTRUM };
    }
  }

  public getSnapshot(): MixerEngineSnapshot {
    const buildDeckSnap = (ch: DeckChannel): DeckSnapshot => {
      const dur =
        Number.isFinite(ch.audio?.duration) && ch.audio.duration > 0
          ? ch.audio.duration
          : ch.scratchNode?.getDurationSec() || ch.analysis?.duration || ch.track?.duration || 0;
      const curTime = ch.scratchActive
        ? ch.scratchPosSec
        : Number.isFinite(ch.audio?.currentTime)
          ? ch.audio.currentTime
          : 0;
      const rate = ch.scratchActive
        ? ch.physics.velocity
        : Number.isFinite(ch.audio?.playbackRate)
          ? ch.audio.playbackRate
          : 1;
      const baseBpm = ch.analysis?.bpm || ch.track?.bpm || null;

      const scratch: DeckScratchSnapshot = {
        isTouching: ch.physics.isTouching,
        isScratchAudioActive: ch.scratchActive,
        bufferReady: ch.bufferReady,
        engineKind: ch.scratchNode ? ch.scratchNode.getEngineKind() : this.scratchEngineKind,
        angleRad: ch.physics.angleRad,
        velocity: ch.scratchActive
          ? ch.physics.velocity
          : !ch.audio.paused
            ? ch.audio.playbackRate || 1
            : 0,
        direction: classifyScratchDirection(
          ch.scratchActive
            ? ch.physics.velocity
            : !ch.audio.paused
              ? ch.audio.playbackRate || 1
              : 0
        ),
        reversePlayback: ch.physics.reversePlayback,
        activeTechnique: ch.activeTechnique?.id || (ch.physics.reversePlayback ? 'reverse' : null),
        faderGateOpen: ch.faderGateOpen,
        cuePointSec: ch.cuePointSec,
      };

      return {
        deckId: ch.id,
        track: ch.track,
        analysis: ch.analysis,
        status: ch.status,
        currentTime: curTime,
        duration: dur,
        volume: ch.volume,
        gainApplied: ch.gainApplied,
        playbackRate: Number.isFinite(ch.audio?.playbackRate) ? ch.audio.playbackRate : 1,
        effectiveBpm: baseBpm ? Math.round(baseBpm * Math.abs(rate || 1) * 10) / 10 : null,
        bassEqDb: ch.bassEqDb,
        error: ch.error,
        scratch,
        echo: {
          ...ch.echo,
          delayMs: Math.round(
            computeEchoDelaySec(
              (baseBpm || 120) * Math.abs(rate || 1),
              ch.echo.beatDivision
            ) * 1000
          ),
        },
      };
    };

    const deckASnap = buildDeckSnap(this.decks.A);
    const deckBSnap = buildDeckSnap(this.decks.B);
    const activeSnap = this.activeDeckId === 'A' ? deckASnap : deckBSnap;

    let secondsUntilTransition: number | null = null;
    if (
      !this.manualScratchOverride &&
      this.transitionPhase === 'armed' &&
      this.activePlan &&
      this.activePlan.transitionDurationSec > 0 &&
      this.config.defaultMode !== 'original'
    ) {
      secondsUntilTransition = Math.max(
        0,
        Math.round((this.activePlan.mixOutSec - activeSnap.currentTime) * 10) / 10
      );
    }

    const isPlaying =
      deckASnap.status === 'playing' ||
      deckBSnap.status === 'playing' ||
      deckASnap.status === 'transitioning' ||
      deckBSnap.status === 'transitioning' ||
      this.decks.A.scratchActive ||
      this.decks.B.scratchActive ||
      this.transitionPhase === 'mixing';

    const limitingActive = Boolean(
      this.limiterNode && typeof this.limiterNode.reduction === 'number' && this.limiterNode.reduction < -0.5
    );
    const meters = isPlaying ? this.computeLiveMeters() : { vu: 0, spectrum: ZERO_SPECTRUM };

    return {
      activeDeck: this.activeDeckId,
      nextDeck: this.getNextDeckId(),
      decks: { A: deckASnap, B: deckBSnap },
      isPlaying,
      masterVolume: this.masterVolume,
      isMuted: this.isMuted,
      crossfaderPosition: this.crossfaderPosition,
      transitionPhase: this.transitionPhase,
      transitionProgress: this.transitionProgress,
      secondsUntilTransition,
      activeTransitionPlan: this.activePlan,
      mode: this.config.defaultMode,
      webAudioActive: this.webAudioActive,
      vuLevel: meters.vu,
      limitingActive,
      djFilterAmount: this.djFilterAmount,
      spectrumBands: meters.spectrum,
      scratchSettings: { ...this.scratchSettings },
      manualScratchOverride: this.manualScratchOverride,
    };
  }

  private emit() {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }
}

let sharedEngine: DualDeckMixerEngine | null = null;
export function getSharedDJMixerEngine(): DualDeckMixerEngine {
  if (!sharedEngine) {
    sharedEngine = new DualDeckMixerEngine();
  }
  return sharedEngine;
}
