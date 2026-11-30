/**
 * DJChanceMix — Core Product & Audio DSP Type Definitions
 * ChanceTEK One | A ChanceTEK Innovation
 */

export type MixMode =
  | 'automix'
  | 'smart-crossfade'
  | 'beatsync'
  | 'harmonic'
  | 'continuous'
  | 'original';

export type CrossfadeCurve = 'equal-power' | 'linear' | 'adaptive' | 'volume-aware';

export type SilenceSensitivity = 'low' | 'medium' | 'high';

export type TransitionType =
  | 'phrase-matched-crossfade'
  | 'beat-matched-blend'
  | 'harmonic-blend'
  | 'outro-to-intro'
  | 'instrumental-bridge'
  | 'vocal-safe-fade'
  | 'adaptive-crossfade'
  | 'gapless-cut'
  | 'direct';

export type HarmonicRelation =
  | 'perfect-match'
  | 'relative-major-minor'
  | 'adjacent-camelot'
  | 'energy-boost'
  | 'compatible-fifth'
  | 'incompatible'
  | 'unknown';

export type TrackSectionType = 'intro' | 'verse' | 'chorus' | 'breakdown' | 'bridge' | 'outro';

export interface TrackSection {
  type: TrackSectionType;
  startSec: number;
  endSec: number;
  avgEnergy: number; // 0..1
  vocalPresence: number; // 0..1
}

export interface ExtendedPause {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface TrackAudioAnalysis {
  trackId: string;
  audioUrlHash: string;
  duration: number;
  sampleRate: number;
  analyzedAt: string;
  analysisStatus: 'idle' | 'analyzing' | 'ready' | 'fallback' | 'error';

  // Tempo & Rhythm
  bpm: number;
  bpmConfidence: number; // 0..1
  beatOffsetSec: number;
  barDurationSec: number;
  timeSignature: '4/4' | '3/4' | 'unknown';
  beatTimestamps: number[];
  downbeats: number[];

  // Harmony & Key
  musicalKey: string; // e.g. "A minor", "C major"
  keyRoot: string; // e.g. "A", "C#"
  keyMode: 'major' | 'minor';
  camelotCode: string; // e.g. "8A", "8B"
  keyConfidence: number; // 0..1
  chromaVector: number[]; // 12 normalized pitch classes C..B

  // Loudness & Dynamics
  integratedLufs: number; // e.g. -12.4
  truePeakDbfs: number; // e.g. -0.3
  dynamicRangeDb: number;
  recommendedGainDb: number; // clamped gain targeting -14 LUFS without clipping

  // Silence & Active Boundaries
  leadingSilenceSec: number;
  trailingSilenceSec: number;
  activeStartSec: number;
  activeEndSec: number;
  extendedPauses: ExtendedPause[];

  // Structure, Energy, Vocal Activity & Waveform
  energyScore: number; // 0..100
  energyCurve: number[]; // 64 normalized bins (0..1)
  vocalActivityCurve: number[]; // 64 normalized bins (0..1)
  introVocalRisk: number; // 0..1
  outroVocalRisk: number; // 0..1
  sections: TrackSection[];
  suggestedCueInSec: number;
  suggestedMixOutSec: number;
  waveformPeaks: number[]; // 160 normalized amplitude peaks (0..1)
}

export interface MixConfiguration {
  userId?: string;
  defaultMode: MixMode;
  crossfadeDurationSec: number; // 2..20
  autoTransitionDuration: boolean;
  crossfadeCurve: CrossfadeCurve;
  maxTempoAdjustmentPercent: number; // 2..16 (default 8)
  allowPitchShift: boolean; // default false (pitch-preserving time stretching)
  harmonicMixingEnabled: boolean;
  silenceSensitivity: SilenceSensitivity;
  removeSilenceGaps: boolean;
  normalizationEnabled: boolean;
  targetLufs: number; // default -14
  eqBassSwapEnabled: boolean;
  vocalProtectionEnabled: boolean;
  updatedAt?: string;
}

export const DEFAULT_MIX_CONFIGURATION: MixConfiguration = {
  defaultMode: 'automix',
  crossfadeDurationSec: 8,
  autoTransitionDuration: true,
  crossfadeCurve: 'equal-power',
  maxTempoAdjustmentPercent: 8,
  allowPitchShift: false,
  harmonicMixingEnabled: true,
  silenceSensitivity: 'medium',
  removeSilenceGaps: true,
  normalizationEnabled: true,
  targetLufs: -14,
  eqBassSwapEnabled: true,
  vocalProtectionEnabled: true,
};

export interface PlaylistMixSettings {
  playlistId: string;
  userId?: string;
  autoMixEnabled: boolean;
  mixingMode: MixMode;
  shuffleAware: boolean;
  updatedAt: string;
}

export interface TransitionPlan {
  fromTrackId: string;
  toTrackId: string;
  mode: MixMode;
  compatibilityScore: number; // 0..100
  confidence: number; // 0..1
  transitionType: TransitionType;

  // Component Sub-Scores (0..100)
  bpmCompatibility: number;
  keyCompatibility: number;
  harmonicRelation: HarmonicRelation;
  energyCompatibility: number;
  genreCompatibility: number;
  vocalOverlapRisk: number; // 0..100 (lower is better)
  beatAlignmentQuality: number;
  transitionPointQuality: number;

  // Execution Parameters
  beatSyncEnabled: boolean;
  tempoAdjustmentPercent: number; // signed % change applied to incoming track during blend
  targetPlaybackRate: number; // e.g. 1.02
  preservePitch: boolean;
  mixOutSec: number; // position in Track A where transition begins
  cueInSec: number; // position in Track B where Track B starts
  transitionDurationSec: number;
  crossfadeCurve: CrossfadeCurve;
  eqSweepEnabled: boolean;

  // Explainability
  rationale: string;
  warnings: string[];
  computedAt: string;
}

export type DeckId = 'A' | 'B';

export type ScratchSkillMode = 'beginner' | 'intermediate' | 'professional';

export type ScratchReleaseBehavior = 'resume-playback' | 'coast-to-play' | 'vinyl-stop';

export type ScratchDirection = 'forward' | 'backward' | 'stopped';

export type ScratchTechniqueId =
  | 'baby'
  | 'forward'
  | 'backward'
  | 'chirp'
  | 'transform'
  | 'flare'
  | 'drag'
  | 'backspin-short'
  | 'backspin-long'
  | 'needle-drop'
  | 'reverse'
  | 'vinyl-brake'
  | 'vinyl-stop';

export interface ScratchSettings {
  skillMode: ScratchSkillMode;
  /** Finger angular-to-audio scratch multiplier (0.4 .. 2.5) */
  sensitivity: number;
  /** Technique macro & scrub speed scaling (0.5 .. 2.0) */
  scratchSpeed: number;
  /** Platter slipmat inertia on release (0.1 tight battle .. 0.95 heavy momentum) */
  inertia: number;
  /** Vinyl Brake slowdown duration in milliseconds (120 .. 2000) */
  brakeTimeMs: number;
  /** What happens when the finger lifts off the platter */
  releaseBehavior: ScratchReleaseBehavior;
}

export const SCRATCH_MODE_PRESETS: Record<
  ScratchSkillMode,
  {
    label: string;
    tagline: string;
    description: string;
    settings: ScratchSettings;
  }
> = {
  beginner: {
    label: 'Beginner',
    tagline: 'Guided Baby & Easy Backspin',
    description:
      'Lower forgiving sensitivity, gentle slipmat damping, auto-resume on release, and guided Baby Scratch & Easy Backspin assists.',
    settings: {
      skillMode: 'beginner',
      sensitivity: 0.78,
      scratchSpeed: 0.9,
      inertia: 0.52,
      brakeTimeMs: 750,
      releaseBehavior: 'resume-playback',
    },
  },
  intermediate: {
    label: 'Intermediate',
    tagline: 'Manual Scratch & Chirp Control',
    description:
      'Balanced sensitivity for crisp forward/backward cuts, Chirp & Transform macros, adjustable vinyl coasting, and custom cue points.',
    settings: {
      skillMode: 'intermediate',
      sensitivity: 1.1,
      scratchSpeed: 1.05,
      inertia: 0.68,
      brakeTimeMs: 600,
      releaseBehavior: 'coast-to-play',
    },
  },
  professional: {
    label: 'Professional',
    tagline: 'Raw 1:1 Dual-Platter Turntablism',
    description:
      'Full high-torque direct-drive manual control across both decks simultaneously, Transform/Flare fader tap, Reverse, Needle Drop, and custom pitch.',
    settings: {
      skillMode: 'professional',
      sensitivity: 1.45,
      scratchSpeed: 1.2,
      inertia: 0.82,
      brakeTimeMs: 420,
      releaseBehavior: 'coast-to-play',
    },
  },
};

export const DEFAULT_SCRATCH_SETTINGS: ScratchSettings = {
  ...SCRATCH_MODE_PRESETS.intermediate.settings,
};

export interface DeckScratchSnapshot {
  isTouching: boolean;
  isScratchAudioActive: boolean;
  bufferReady: boolean;
  engineKind: 'audioworklet' | 'script-fallback' | 'html-fallback';
  /** Current platter angle in radians (synchronized to actual audio playback) */
  angleRad: number;
  /** Live signed velocity multiplier (1.0 = normal fwd, -1.0 = reverse, 0 = stopped) */
  velocity: number;
  direction: ScratchDirection;
  reversePlayback: boolean;
  activeTechnique: ScratchTechniqueId | null;
  faderGateOpen: boolean;
  /** User-set Cue anchor point in seconds */
  cuePointSec: number;
}

export type EchoBeatDivision = '1/8' | '1/4' | '1/2' | '3/4' | '1/1';

export interface DeckEchoState {
  enabled: boolean;
  /** Tempo-locked beat division relative to deck BPM */
  beatDivision: EchoBeatDivision;
  /** Active delay spacing in milliseconds (clamped 60ms..1900ms) */
  delayMs: number;
  /** Echo wet send level (0..1) */
  wet: number;
  /** Echo repeat decay / feedback (0.1..0.85) */
  feedback: number;
  /** True while 1-tap Post-Fader Echo Out is active */
  echoOutActive: boolean;
}

export const DEFAULT_DECK_ECHO_STATE: DeckEchoState = {
  enabled: false,
  beatDivision: '3/4',
  delayMs: 375,
  wet: 0.45,
  feedback: 0.52,
  echoOutActive: false,
};

export const ECHO_BEAT_DIVISIONS: EchoBeatDivision[] = ['1/8', '1/4', '1/2', '3/4', '1/1'];

export function computeEchoDelaySec(bpm: number | null | undefined, division: EchoBeatDivision): number {
  const safeBpm = bpm && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240 ? bpm : 120;
  const beatSec = 60 / safeBpm;
  const mult =
    division === '1/8'
      ? 0.125
      : division === '1/4'
        ? 0.25
        : division === '1/2'
          ? 0.5
          : division === '3/4'
            ? 0.75
            : 1.0;
  return Math.max(0.06, Math.min(1.9, Math.round(beatSec * mult * 1000) / 1000));
}

export interface DJTrackSource {
  id: string;
  title: string;
  artistName: string;
  albumTitle?: string;
  coverUrl: string;
  audioUrl: string;
  duration: number;
  genre: string;
  bpm?: number;
  crateId?: string;
  sourceType: 'catalog' | 'indexeddb' | 'local-file' | 'authorized-stream';
  localFile?: File;
}

export interface DeckSnapshot {
  deckId: DeckId;
  track: DJTrackSource | null;
  analysis: TrackAudioAnalysis | null;
  status: 'empty' | 'loading' | 'ready' | 'playing' | 'paused' | 'transitioning' | 'error';
  currentTime: number;
  duration: number;
  volume: number; // 0..1 deck trim
  gainApplied: number; // live crossfade+norm gain 0..1.5
  playbackRate: number;
  effectiveBpm: number | null;
  bassEqDb: number;
  error?: string | null;
  scratch: DeckScratchSnapshot;
  echo: DeckEchoState;
}

export type TransitionPhase = 'idle' | 'preparing' | 'armed' | 'mixing' | 'completing';

export interface MixerEngineSnapshot {
  activeDeck: DeckId;
  nextDeck: DeckId;
  decks: Record<DeckId, DeckSnapshot>;
  isPlaying: boolean;
  masterVolume: number; // 0..1
  isMuted: boolean;
  crossfaderPosition: number; // 0 = full Deck A, 1 = full Deck B
  transitionPhase: TransitionPhase;
  transitionProgress: number; // 0..1
  secondsUntilTransition: number | null;
  activeTransitionPlan: TransitionPlan | null;
  mode: MixMode;
  webAudioActive: boolean;
  vuLevel: number; // 0..1 live master RMS
  limitingActive: boolean;
  /** DJ Color Filter sweep: -1 = deep low-pass, 0 = clean flat bypass, +1 = airy high-pass */
  djFilterAmount: number;
  /** Live 16-band master frequency bars (0..1) while actively playing */
  spectrumBands: number[];
  /** Current touchscreen scratching preferences */
  scratchSettings: ScratchSettings;
  /** True while the user is manually scratching / braking / reversing (overrides AutoMix) */
  manualScratchOverride: boolean;
}

export const MIX_MODE_META: Record<
  MixMode,
  {
    label: string;
    shortLabel: string;
    tagline: string;
    description: string;
  }
> = {
  automix: {
    label: 'AutoMix',
    shortLabel: 'AutoMix',
    tagline: 'Full AI DJ Intelligence',
    description:
      'Automatically blends BPM beat-matching, Camelot harmonic alignment, phrase transition points, vocal protection, and adaptive crossfading.',
  },
  'smart-crossfade': {
    label: 'Smart Crossfade',
    shortLabel: 'Smart Fade',
    tagline: 'Clean Smooth Blends',
    description:
      'Executes smooth volume-aware crossfades at optimal outro/intro points without altering tempo or forcing beat sync.',
  },
  beatsync: {
    label: 'BeatSync',
    shortLabel: 'BeatSync',
    tagline: 'Club Tempo & Beat Lock',
    description:
      'Prioritizes tempo synchronization, beat-grid phase locking, and low-end bass EQ swaps for seamless club-style DJ transitions.',
  },
  harmonic: {
    label: 'Harmonic Mix',
    shortLabel: 'Harmonic',
    tagline: 'Camelot Key Blending',
    description:
      'Prioritizes musical key compatibility and extended harmonic transitions between compatible Camelot keys while preventing clashes.',
  },
  continuous: {
    label: 'Continuous Play',
    shortLabel: 'Continuous',
    tagline: 'Zero Dead Air',
    description:
      'Eliminates unnecessary trailing and leading silence between tracks, upgrading to gentle blends when songs align cleanly.',
  },
  original: {
    label: 'Original Playback',
    shortLabel: 'Original',
    tagline: 'Unmodified Studio Master',
    description:
      'Plays every recording start-to-finish with zero crossfade, tempo changes, or automatic transitions.',
  },
};

