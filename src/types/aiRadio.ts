// ============================================================
// ChanceTEK One AI Internet Radio — Domain Types & Constants
// Official Station: CHANCETEK ONE AI INTERNET RADIO
// Format: Neo Soul / R&B (All Eras, 70s–80s, 90s–2000s)
// Agentic AI Radio DJ: Chancellor
// ============================================================

export const OFFICIAL_RADIO_IDENTITY = {
  stationName: 'CHANCETEK ONE AI INTERNET RADIO',
  stationNameTitle: 'ChanceTEK One AI Internet Radio',
  format: 'Neo Soul / R&B',
  hostName: 'Chancellor',
  hostRole: 'Agentic AI Radio DJ',
  tagline: 'Where Neo Soul Meets the Algorithm.',
  primaryBranding:
    "You're listening to ChanceTEK One AI Internet Radio. Bringing you the sounds of Neo Soul and R&B, selected and mixed by Chancellor.",
  initialWelcomeScript:
    "You're listening to ChanceTEK One AI Internet Radio. Bringing you the sounds of Neo Soul and R&B, selected and mixed by Chancellor. Where Neo Soul meets the algorithm. Let's ease into the vibe with 'Teenage Love Affair' by Alicia Keys.",
  defaultOfflineMessage:
    'ChanceTEK One AI Internet Radio is temporarily offline for studio maintenance. Please check back shortly.',
  developedBy: 'Chancellor @ ChanceTEK',
} as const;

export type RadioStationId = 'all-eras' | '70s-80s' | '90s-2000s';

export interface RadioStationDefinition {
  id: RadioStationId;
  name: string;
  shortName: string;
  decadeLabel: string;
  description: string;
  yearMin: number | null;
  yearMax: number | null;
  /** Decade-specific stations require verified catalog release years (never guessed/fabricated) */
  requiresVerifiedYear: boolean;
  prioritizeNeoSoul: boolean;
}

/**
 * Extensible station registry — additional decade/sub-format stations can be appended cleanly.
 */
export const RADIO_STATIONS: RadioStationDefinition[] = [
  {
    id: 'all-eras',
    name: 'Neo Soul / R&B — All Eras',
    shortName: 'All Eras',
    decadeLabel: 'All Decades',
    description:
      'The complete Chancellor signature blend spanning classic soul, 90s–2000s Neo Soul, and smooth contemporary R&B.',
    yearMin: null,
    yearMax: null,
    requiresVerifiedYear: false,
    prioritizeNeoSoul: true,
  },
  {
    id: '70s-80s',
    name: 'Neo Soul / R&B — 70s–80s',
    shortName: '70s–80s',
    decadeLabel: '1970–1989',
    description:
      'Timeless Soul, Quiet Storm, and Classic R&B strictly verified from 1970 through 1989.',
    yearMin: 1970,
    yearMax: 1989,
    requiresVerifiedYear: true,
    prioritizeNeoSoul: false,
  },
  {
    id: '90s-2000s',
    name: 'Neo Soul / R&B — 90s–2000s',
    shortName: '90s–2000s',
    decadeLabel: '1990–2009',
    description:
      'Golden-era Neo Soul, Contemporary R&B, and Smooth R&B strictly verified from 1990 through 2009.',
    yearMin: 1990,
    yearMax: 2009,
    requiresVerifiedYear: true,
    prioritizeNeoSoul: true,
  },
];

export function getRadioStationDefinition(stationId?: string | null): RadioStationDefinition {
  return RADIO_STATIONS.find((s) => s.id === stationId) || RADIO_STATIONS[0];
}

export type ChancellorVoiceId = 'cedar' | 'onyx' | 'ash' | 'ballad' | 'verse' | 'echo';

export interface OpenAiVoiceStatus {
  configured: boolean;
  source: 'env' | 'admin-vault' | 'none';
  maskedKey: string | null;
  llmModel: string;
  ttsModel: string;
  whisperModel: string;
}

export type DjIntroFrequency = 'every-song' | 'selective' | 'breaks-only';

export type BroadcastPhase =
  | 'off'
  | 'standby'
  | 'offline'
  | 'welcome'
  | 'dj-intro'
  | 'playing'
  | 'crossfading'
  | 'reconnecting'
  | 'commercial-break'
  | 'guest-gate'
  | 'paused'
  | 'error';

export type BroadcastLogType =
  | 'song'
  | 'welcome'
  | 'dj-intro'
  | 'commercial'
  | 'weather'
  | 'entertainment'
  | 'recovery'
  | 'station'
  | 'system';

export interface RadioCommercialSpot {
  id: string;
  title: string;
  category: 'station-id' | 'dj-id' | 'branding' | 'sponsor' | 'custom';
  script: string;
  approved: boolean;
  /** Optional pre-recorded approved commercial audio file URL */
  audioUrl?: string;
  createdAt?: string;
}

export interface AiRadioConfig {
  stationName: string;
  format: string;
  hostName: string;
  tagline: string;
  /** Global admin station availability ON/OFF control (separate from listener OFF button) */
  stationEnabled: boolean;
  stationOfflineMessage: string;
  /** Optional per-station admin disable list */
  disabledStationIds: RadioStationId[];
  /** Chancellor TTS Master ON/OFF toggle */
  ttsEnabled: boolean;
  /** Keep false so robotic OS browser voices NEVER replace OpenAI's smooth studio voice */
  allowBrowserVoiceFallback: boolean;
  /** Editable Station Welcome TTS Studio configuration */
  welcomeEnabled: boolean;
  welcomeScript: string;
  welcomeApproved: boolean;
  welcomeApprovedAt: string | null;
  /** Number of completed songs between automated commercial breaks (default: 3) */
  commercialFrequency: number;
  commercialsEnabled: boolean;
  weatherEnabled: boolean;
  defaultWeatherLocation: string;
  entertainmentEnabled: boolean;
  /** Crossfade mix & blend duration in seconds (default: 15s seamless DJ blend) */
  crossfadeSeconds: number;
  loudnessNormalization: boolean;
  djIntroFrequency: DjIntroFrequency;
  chancellorVoice: ChancellorVoiceId;
  chancellorVoiceSpeed: number;
  /** Internal schema revision so upgraded stations inherit new 15s mix & upbeat voice defaults once */
  mixProfileVersion?: number;
  commercials: RadioCommercialSpot[];
  excludedTrackIds: string[];
  includedTrackIds: string[];
  updatedAt: string;
}

export const OFFICIAL_STATION_COMMERCIALS: RadioCommercialSpot[] = [
  {
    id: 'comm-official-1',
    title: 'Commercial 1 — Primary Station Identification',
    category: 'station-id',
    script:
      "You're listening to ChanceTEK One AI Internet Radio. Bringing you the smoothest sounds of Neo Soul and R&B. I'm Chancellor, keeping the music flowing.",
    approved: true,
  },
  {
    id: 'comm-official-2',
    title: 'Commercial 2 — Chancellor Identification',
    category: 'dj-id',
    script:
      "You're listening to Chancellor at ChanceTEK One. Sit back, relax, and enjoy the sounds of Neo Soul and R&B. We've got your soundtrack covered.",
    approved: true,
  },
  {
    id: 'comm-official-3',
    title: 'Commercial 3 — Station Branding',
    category: 'branding',
    script:
      'This is ChanceTEK One AI Internet Radio. Your destination for Neo Soul, R&B, and soulful sounds. Stay right here. The music never stops.',
    approved: true,
  },
  {
    id: 'comm-official-4',
    title: 'Commercial 4 — Smooth Introduction',
    category: 'station-id',
    script:
      "Good music, good energy, and nothing but soul. You're tuned in to ChanceTEK One AI Internet Radio. I'm Chancellor. Let's keep it moving.",
    approved: true,
  },
  {
    id: 'comm-official-5',
    title: 'Commercial 5 — Brand Recognition',
    category: 'branding',
    script:
      "You're listening to Chancellor at ChanceTEK One. The home of Neo Soul and R&B. Wherever you're listening, we've got the soundtrack.",
    approved: true,
  },
  {
    id: 'comm-official-6',
    title: 'Commercial 6 — Short Station Identification',
    category: 'station-id',
    script:
      "ChanceTEK One AI Internet Radio. Neo Soul. R&B. Real music. You're right where you belong.",
    approved: true,
  },
  {
    id: 'comm-official-7',
    title: 'Commercial 7 — Personalized DJ Introduction',
    category: 'dj-id',
    script:
      "What's happening, music lovers? Chancellor here, bringing you another selection of soulful sounds. You're listening to ChanceTEK One AI Internet Radio.",
    approved: true,
  },
  {
    id: 'comm-official-8',
    title: 'Commercial 8 — Signature Identification',
    category: 'branding',
    script:
      "Stay connected. Stay soulful. You're listening to ChanceTEK One, where Neo Soul meets the algorithm.",
    approved: true,
  },
];

export const DEFAULT_AI_RADIO_CONFIG: AiRadioConfig = {
  stationName: OFFICIAL_RADIO_IDENTITY.stationName,
  format: OFFICIAL_RADIO_IDENTITY.format,
  hostName: OFFICIAL_RADIO_IDENTITY.hostName,
  tagline: OFFICIAL_RADIO_IDENTITY.tagline,
  stationEnabled: true,
  stationOfflineMessage: OFFICIAL_RADIO_IDENTITY.defaultOfflineMessage,
  disabledStationIds: [],
  ttsEnabled: true,
  allowBrowserVoiceFallback: false,
  welcomeEnabled: true,
  welcomeScript: OFFICIAL_RADIO_IDENTITY.initialWelcomeScript,
  welcomeApproved: true,
  welcomeApprovedAt: '2026-12-06T00:00:00.000Z',
  commercialFrequency: 3,
  commercialsEnabled: true,
  weatherEnabled: true,
  defaultWeatherLocation: 'Atlanta, GA',
  entertainmentEnabled: true,
  crossfadeSeconds: 15,
  loudnessNormalization: true,
  djIntroFrequency: 'selective',
  chancellorVoice: 'cedar',
  chancellorVoiceSpeed: 0.98,
  mixProfileVersion: 2,
  commercials: OFFICIAL_STATION_COMMERCIALS,
  excludedTrackIds: [],
  includedTrackIds: [],
  updatedAt: '2026-12-06T00:00:00.000Z',
};

export interface VerifiedWeatherReport {
  available: boolean;
  locationLabel: string;
  temperatureF: number;
  condition: string;
  precipitationText: string | null;
  highF: number | null;
  lowF: number | null;
  precipitationChancePct: number | null;
  localTimeFormatted: string;
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
  timezone: string;
  fetchedAt: string;
  provider: 'open-meteo';
}

export interface VerifiedEntertainmentHeadline {
  id: string;
  title: string;
  summary: string;
  source: string;
  publishedAt: string;
  link?: string;
}

export interface VerifiedEntertainmentReport {
  available: boolean;
  items: VerifiedEntertainmentHeadline[];
  fetchedAt: string;
}

export interface VerifiedMarketIndexQuote {
  symbol: string;
  name: string;
  price: number;
  changePercent: number;
}

export interface VerifiedCryptoQuote {
  symbol: string;
  name: string;
  priceUsd: number;
  changePercent24h: number;
}

export interface VerifiedNationalHeadline {
  id: string;
  title: string;
  source: string;
  publishedAt: string;
  link?: string;
}

export interface VerifiedDailyBriefingReport {
  available: boolean;
  stocks: VerifiedMarketIndexQuote[];
  crypto: VerifiedCryptoQuote[];
  nationalNews: VerifiedNationalHeadline[];
  fetchedAt: string;
}

export interface CommercialDailyBriefingPayload {
  stocks?: VerifiedMarketIndexQuote[];
  crypto?: VerifiedCryptoQuote[];
  nationalHeadline?: VerifiedNationalHeadline | null;
}

export interface EligibleRadioTrack {
  id: string;
  title: string;
  artistName: string;
  albumTitle?: string;
  genre: string;
  subgenre: string;
  tags: string[];
  /** Verified release year from catalog/album metadata (null when missing or uncertain — never fabricated) */
  releaseYear: number | null;
  yearVerified: boolean;
  duration: number;
  bpm: number;
  energy: 'low' | 'medium' | 'high';
  mood: string;
  coverUrl: string;
  audioUrl: string;
  formatTier: 'neo-soul' | 'contemporary-rnb' | 'classic-rnb' | 'soul' | 'alt-rnb' | 'admin-approved';
  confidence: number;
  classificationReason: string;
}

export interface BroadcastLogEntry {
  id: string;
  type: BroadcastLogType;
  title: string;
  detail: string;
  stationId?: RadioStationId;
  timestamp: string;
}

export interface TtsMetricsSnapshot {
  serviceStatus: 'ready' | 'fallback' | 'disabled' | 'error';
  activeVoice: ChancellorVoiceId;
  voiceSpeed: number;
  lastModelUsed: string | null;
  lastGeneratedText: string | null;
  lastGeneratedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  /** Counts ONLY live broadcast announcements (previews never inflate this metric) */
  announcementsGenerated: number;
  announcementsPlayed: number;
  announcementFailures: number;
  welcomeStatus: 'approved' | 'draft' | 'disabled';
  djStatus: 'idle' | 'generating' | 'speaking' | 'disabled' | 'error';
}

export type TrackHealthStatus = 'healthy' | 'retrying' | 'suppressed' | 'disabled';

export interface TrackPlaybackHealthRecord {
  trackId: string;
  title: string;
  artistName: string;
  audioUrl: string;
  stationId: RadioStationId;
  successCount: number;
  skipCount: number;
  retryAttempts: number;
  failureCount: number;
  lastError: string | null;
  lastFailedAt: string | null;
  lastSuccessAt: string | null;
  /** Epoch ms until which a repeatedly failing track is suppressed from active rotation */
  suppressedUntil: number | null;
  manuallyDisabled: boolean;
  status: TrackHealthStatus;
}

export interface PlaybackRecoveryEvent {
  id: string;
  timestamp: string;
  stationId: RadioStationId;
  failedTrackId: string;
  failedTrackTitle: string;
  failedArtistName: string;
  audioUrl: string;
  reason: string;
  retryAttempts: number;
  suppressed: boolean;
  recoveredToTrackId: string | null;
  recoveredToTitle: string | null;
}

export interface RadioAdminAuditEntry {
  id: string;
  timestamp: string;
  actorEmail: string;
  action:
    | 'retry-track'
    | 'recheck-track'
    | 'disable-track'
    | 'restore-track'
    | 'station-power'
    | 'tts-config'
    | 'welcome-approve';
  target: string;
  detail: string;
}

export interface RadioHealthStoreData {
  tracks: Record<string, TrackPlaybackHealthRecord>;
  recoveryEvents: PlaybackRecoveryEvent[];
  auditLog: RadioAdminAuditEntry[];
  ttsMetrics: Partial<TtsMetricsSnapshot>;
  totals: {
    songsPlayed: number;
    breaksAired: number;
    tracksSkippedOnError: number;
    recoveriesCompleted: number;
  };
  updatedAt: string;
}

export interface ChancellorBroadcastSnapshot {
  phase: BroadcastPhase;
  /** Listener personal power state (false = OFF AIR, true = ON AIR) */
  listenerPowerOn: boolean;
  /** Global admin availability state */
  stationOnline: boolean;
  stationOfflineMessage: string;
  /** Active selectable Neo Soul / R&B decade station */
  activeStationId: RadioStationId;
  activeStation: RadioStationDefinition;
  stationPoolCounts: Record<RadioStationId, number>;
  /** Notice shown when user switches station without interrupting current song */
  pendingStationNotice: string | null;
  isLive: boolean;
  isMuted: boolean;
  volume: number;
  currentTrack: EligibleRadioTrack | null;
  nextTrack: EligibleRadioTrack | null;
  upNext: EligibleRadioTrack[];
  recentlyPlayed: EligibleRadioTrack[];
  eligibleCount: number;
  currentTime: number;
  duration: number;
  /** Accurate counter of completed songs since last commercial break (0..commercialFrequency) */
  completedSongsSinceBreak: number;
  totalSongsPlayed: number;
  totalCommercialBreaks: number;
  chancellorSpeaking: boolean;
  chancellorScript: string;
  chancellorSegmentLabel: string;
  activeCommercialTitle: string | null;
  weatherReport: VerifiedWeatherReport | null;
  entertainmentReport: VerifiedEntertainmentReport | null;
  broadcastLog: BroadcastLogEntry[];
  ttsMetrics: TtsMetricsSnapshot;
  suppressedTrackIds: string[];
  recentRecoveryEvents: PlaybackRecoveryEvent[];
  spectrum: number[];
  statusNotice: string | null;
  error: string | null;
  /** 3-song free guest preview gate state for unauthenticated visitors arriving via shared radio links */
  guestPreview: {
    isGuest: boolean;
    songsCompleted: number;
    songsRemaining: number;
    maxSongs: number;
    limitReached: boolean;
  };
}
