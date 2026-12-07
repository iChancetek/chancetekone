// ============================================================
// ChanceTEK One AI Internet Radio — Domain Types & Constants
// Official Station: CHANCETEK ONE AI INTERNET RADIO
// Format: Neo Soul / R&B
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
  developedBy: 'Chancellor @ ChanceTEK',
} as const;

export type ChancellorVoiceId = 'onyx' | 'ash' | 'echo';

export type DjIntroFrequency = 'every-song' | 'selective' | 'breaks-only';

export type BroadcastPhase =
  | 'standby'
  | 'welcome'
  | 'dj-intro'
  | 'playing'
  | 'crossfading'
  | 'commercial-break'
  | 'paused'
  | 'error';

export type BroadcastLogType =
  | 'song'
  | 'welcome'
  | 'dj-intro'
  | 'commercial'
  | 'weather'
  | 'entertainment'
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
  /** Number of completed songs between automated commercial breaks (default: 3) */
  commercialFrequency: number;
  commercialsEnabled: boolean;
  weatherEnabled: boolean;
  defaultWeatherLocation: string;
  entertainmentEnabled: boolean;
  /** Crossfade transition duration in seconds (0 = clean segue, 4.5 = smooth radio blend) */
  crossfadeSeconds: number;
  loudnessNormalization: boolean;
  djIntroFrequency: DjIntroFrequency;
  chancellorVoice: ChancellorVoiceId;
  chancellorVoiceSpeed: number;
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
  commercialFrequency: 3,
  commercialsEnabled: true,
  weatherEnabled: true,
  defaultWeatherLocation: 'Atlanta, GA',
  entertainmentEnabled: true,
  crossfadeSeconds: 4.5,
  loudnessNormalization: true,
  djIntroFrequency: 'selective',
  chancellorVoice: 'onyx',
  chancellorVoiceSpeed: 0.94,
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

export interface EligibleRadioTrack {
  id: string;
  title: string;
  artistName: string;
  albumTitle?: string;
  genre: string;
  subgenre: string;
  tags: string[];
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
  timestamp: string;
}

export interface ChancellorBroadcastSnapshot {
  phase: BroadcastPhase;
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
  spectrum: number[];
  error: string | null;
}

