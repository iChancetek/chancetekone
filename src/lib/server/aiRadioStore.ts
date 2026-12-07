/**
 * ChanceTEK One AI Internet Radio — Persistent Server Configuration & Playback Health Store
 *
 * Persists:
 * 1. Chancellor's broadcast settings, global station power, TTS/Welcome Studio config,
 *    commercial frequency, approved Station IDs, and catalog overrides ->
 *    Firestore (`ai_radio_config/chancellor_neo_soul_rnb`) + `.data/ai_radio_config.json`.
 * 2. Playback Health, Recovery Events, TTS operational metrics, and Admin Audit Log ->
 *    Firestore (`ai_radio_config/chancellor_playback_health`) + `.data/ai_radio_health.json`.
 */

import fs from 'fs';
import path from 'path';
import { getFirebaseAdmin } from '../../../firebaseAdmin.js';
import {
  AiRadioConfig,
  ChancellorVoiceId,
  DEFAULT_AI_RADIO_CONFIG,
  DjIntroFrequency,
  OFFICIAL_RADIO_IDENTITY,
  OFFICIAL_STATION_COMMERCIALS,
  OpenAiVoiceStatus,
  PlaybackRecoveryEvent,
  RADIO_STATIONS,
  RadioAdminAuditEntry,
  RadioCommercialSpot,
  RadioHealthStoreData,
  RadioStationId,
  TrackPlaybackHealthRecord,
  TtsMetricsSnapshot,
} from '@/types/aiRadio';

const COLLECTION = 'ai_radio_config';
const CONFIG_DOC_ID = 'chancellor_neo_soul_rnb';
const HEALTH_DOC_ID = 'chancellor_playback_health';
const SECRET_DOC_ID = 'chancellor_openai_secret';
const CACHE_TTL_MS = 3_000;

let configMemoryCache: { config: AiRadioConfig; ts: number } | null = null;
let healthMemoryCache: { data: RadioHealthStoreData; ts: number } | null = null;
let secretMemoryCache: { apiKey: string; ts: number } | null = null;
let healthWriteQueue: Promise<unknown> = Promise.resolve();

function canUseFirebaseAdmin(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    (process.env.FIREBASE_ADMIN_PRIVATE_KEY && process.env.FIREBASE_ADMIN_CLIENT_EMAIL)
  );
}

function getLocalConfigPath(): string {
  return path.join(process.cwd(), '.data', 'ai_radio_config.json');
}

function getLocalHealthPath(): string {
  return path.join(process.cwd(), '.data', 'ai_radio_health.json');
}

function getLocalSecretPath(): string {
  return path.join(process.cwd(), '.data', 'ai_radio_secret.json');
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function readLocalJson<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return null;
  }
}

function writeLocalJson(filePath: string, data: unknown): void {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    if (!process.env.K_SERVICE) {
      console.warn('[aiRadioStore] Local JSON write warning:', err);
    }
  }
}

function sanitizeCommercial(raw: any, idx: number): RadioCommercialSpot | null {
  if (!raw || typeof raw !== 'object') return null;
  const script = typeof raw.script === 'string' ? raw.script.trim().slice(0, 600) : '';
  if (!script) return null;
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim().slice(0, 80)
      : `comm-custom-${Date.now()}-${idx}`;
  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim().slice(0, 120)
      : `Station Announcement ${idx + 1}`;
  const validCategories = ['station-id', 'dj-id', 'branding', 'sponsor', 'custom'] as const;
  const category = validCategories.includes(raw.category) ? raw.category : 'custom';
  const audioUrl =
    typeof raw.audioUrl === 'string' &&
      raw.audioUrl.trim() &&
      !raw.audioUrl.trim().startsWith('blob:')
      ? raw.audioUrl.trim().slice(0, 500)
      : undefined;

  return {
    id,
    title,
    category,
    script,
    approved: raw.approved !== false,
    ...(audioUrl ? { audioUrl } : {}),
    ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
  };
}

export function sanitizeAiRadioConfig(
  raw: any,
  base: AiRadioConfig = DEFAULT_AI_RADIO_CONFIG
): AiRadioConfig {
  const input = raw && typeof raw === 'object' ? raw : {};

  const freqRaw = Number(input.commercialFrequency);
  const commercialFrequency = Number.isFinite(freqRaw)
    ? Math.max(1, Math.min(20, Math.round(freqRaw)))
    : base.commercialFrequency;

  const prevVersion = Number(input.mixProfileVersion) || 1;
  const xfadeRaw = Number(input.crossfadeSeconds);
  let crossfadeSeconds = Number.isFinite(xfadeRaw)
    ? Math.max(0, Math.min(25, Math.round(xfadeRaw * 2) / 2))
    : base.crossfadeSeconds;

  const speedRaw = Number(input.chancellorVoiceSpeed);
  let chancellorVoiceSpeed = Number.isFinite(speedRaw)
    ? Math.max(0.82, Math.min(1.15, Math.round(speedRaw * 100) / 100))
    : base.chancellorVoiceSpeed;

  // One-time seamless migration for legacy v1 configs still sitting on old 4.5s / 0.92x defaults
  if (prevVersion < 2) {
    if (crossfadeSeconds === 4.5) crossfadeSeconds = 15;
    if (chancellorVoiceSpeed === 0.92 || chancellorVoiceSpeed === 0.94) chancellorVoiceSpeed = 0.98;
  }

  const validVoices: ChancellorVoiceId[] = ['cedar', 'onyx', 'ash', 'ballad', 'verse', 'echo'];
  const chancellorVoice: ChancellorVoiceId = validVoices.includes(input.chancellorVoice)
    ? input.chancellorVoice
    : base.chancellorVoice;

  const validFreqs: DjIntroFrequency[] = ['every-song', 'selective', 'breaks-only'];
  const djIntroFrequency: DjIntroFrequency = validFreqs.includes(input.djIntroFrequency)
    ? input.djIntroFrequency
    : base.djIntroFrequency;

  let commercials: RadioCommercialSpot[] = base.commercials;
  if (Array.isArray(input.commercials)) {
    const cleaned = input.commercials
      .map((c: any, idx: number) => sanitizeCommercial(c, idx))
      .filter((c: RadioCommercialSpot | null): c is RadioCommercialSpot => Boolean(c))
      .slice(0, 50);
    commercials = cleaned.length > 0 ? cleaned : OFFICIAL_STATION_COMMERCIALS;
  }

  const sanitizeIdList = (arr: any, fallback: string[]) =>
    Array.isArray(arr)
      ? Array.from(
        new Set(
          arr
            .filter((v: any) => typeof v === 'string' && v.trim().length > 0)
            .map((v: string) => v.trim())
        )
      ).slice(0, 500)
      : fallback;

  const validStationIds = new Set<RadioStationId>(RADIO_STATIONS.map((s) => s.id));
  const disabledStationIds: RadioStationId[] = Array.isArray(input.disabledStationIds)
    ? Array.from(
      new Set(
        input.disabledStationIds.filter((id: any): id is RadioStationId =>
          validStationIds.has(id)
        )
      )
    )
    : base.disabledStationIds || [];

  const welcomeScript =
    typeof input.welcomeScript === 'string' && input.welcomeScript.trim().length > 0
      ? input.welcomeScript.trim().slice(0, 700)
      : base.welcomeScript || OFFICIAL_RADIO_IDENTITY.initialWelcomeScript;

  const stationOfflineMessage =
    typeof input.stationOfflineMessage === 'string' && input.stationOfflineMessage.trim().length > 0
      ? input.stationOfflineMessage.trim().slice(0, 260)
      : base.stationOfflineMessage || OFFICIAL_RADIO_IDENTITY.defaultOfflineMessage;

  return JSON.parse(
    JSON.stringify({
      stationName: OFFICIAL_RADIO_IDENTITY.stationName,
      format: OFFICIAL_RADIO_IDENTITY.format,
      hostName: OFFICIAL_RADIO_IDENTITY.hostName,
      tagline: OFFICIAL_RADIO_IDENTITY.tagline,
      stationEnabled:
        typeof input.stationEnabled === 'boolean'
          ? input.stationEnabled
          : base.stationEnabled !== false,
      stationOfflineMessage,
      disabledStationIds,
      ttsEnabled:
        typeof input.ttsEnabled === 'boolean' ? input.ttsEnabled : base.ttsEnabled !== false,
      allowBrowserVoiceFallback:
        typeof input.allowBrowserVoiceFallback === 'boolean'
          ? input.allowBrowserVoiceFallback
          : Boolean(base.allowBrowserVoiceFallback),
      welcomeEnabled:
        typeof input.welcomeEnabled === 'boolean'
          ? input.welcomeEnabled
          : base.welcomeEnabled !== false,
      welcomeScript,
      welcomeApproved:
        typeof input.welcomeApproved === 'boolean'
          ? input.welcomeApproved
          : base.welcomeApproved !== false,
      welcomeApprovedAt:
        typeof input.welcomeApprovedAt === 'string'
          ? input.welcomeApprovedAt
          : input.welcomeApprovedAt === null
            ? null
            : base.welcomeApprovedAt || null,
      commercialFrequency,
      commercialsEnabled:
        typeof input.commercialsEnabled === 'boolean'
          ? input.commercialsEnabled
          : base.commercialsEnabled,
      weatherEnabled:
        typeof input.weatherEnabled === 'boolean' ? input.weatherEnabled : base.weatherEnabled,
      defaultWeatherLocation:
        typeof input.defaultWeatherLocation === 'string' && input.defaultWeatherLocation.trim()
          ? input.defaultWeatherLocation.trim().slice(0, 100)
          : base.defaultWeatherLocation,
      entertainmentEnabled:
        typeof input.entertainmentEnabled === 'boolean'
          ? input.entertainmentEnabled
          : base.entertainmentEnabled,
      crossfadeSeconds,
      loudnessNormalization:
        typeof input.loudnessNormalization === 'boolean'
          ? input.loudnessNormalization
          : base.loudnessNormalization,
      djIntroFrequency,
      chancellorVoice,
      chancellorVoiceSpeed,
      mixProfileVersion: 2,
      commercials,
      excludedTrackIds: sanitizeIdList(input.excludedTrackIds, base.excludedTrackIds),
      includedTrackIds: sanitizeIdList(input.includedTrackIds, base.includedTrackIds),
      updatedAt:
        typeof input.updatedAt === 'string' ? input.updatedAt : new Date().toISOString(),
    })
  ) as AiRadioConfig;
}

export async function getServerAiRadioConfig(): Promise<AiRadioConfig> {
  if (configMemoryCache && Date.now() - configMemoryCache.ts < CACHE_TTL_MS) {
    return configMemoryCache.config;
  }

  let cloudRaw: any = null;
  if (canUseFirebaseAdmin()) {
    try {
      cloudRaw = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const snap = await adminDb.collection(COLLECTION).doc(CONFIG_DOC_ID).get();
          return snap.exists ? snap.data() : null;
        })(),
        6_000,
        null
      );
    } catch {
      cloudRaw = null;
    }
  }

  const localRaw = readLocalJson<Partial<AiRadioConfig>>(getLocalConfigPath());
  const chosen = cloudRaw || localRaw || DEFAULT_AI_RADIO_CONFIG;
  const sanitized = sanitizeAiRadioConfig(chosen, DEFAULT_AI_RADIO_CONFIG);
  configMemoryCache = { config: sanitized, ts: Date.now() };
  return sanitized;
}

export async function saveServerAiRadioConfig(
  patch: Partial<AiRadioConfig>
): Promise<AiRadioConfig> {
  const current = await getServerAiRadioConfig();
  const next = sanitizeAiRadioConfig(
    { ...current, ...patch, updatedAt: new Date().toISOString() },
    current
  );

  writeLocalJson(getLocalConfigPath(), next);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COLLECTION).doc(CONFIG_DOC_ID).set(next, { merge: false });
        })(),
        8_000,
        undefined
      );
    } catch (err) {
      console.warn('[aiRadioStore] Firestore config write warning (saved locally):', err);
    }
  }

  configMemoryCache = { config: next, ts: Date.now() };
  return next;
}

// ── Persistent Playback Health, Recovery Telemetry & Admin Audit Log ─────────

export function createEmptyHealthStore(): RadioHealthStoreData {
  return {
    tracks: {},
    recoveryEvents: [],
    auditLog: [],
    ttsMetrics: {
      announcementsGenerated: 0,
      announcementsPlayed: 0,
      announcementFailures: 0,
    },
    totals: {
      songsPlayed: 0,
      breaksAired: 0,
      tracksSkippedOnError: 0,
      recoveriesCompleted: 0,
    },
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeHealthStore(raw: any): RadioHealthStoreData {
  const base = createEmptyHealthStore();
  if (!raw || typeof raw !== 'object') return base;
  return {
    tracks: raw.tracks && typeof raw.tracks === 'object' ? raw.tracks : {},
    recoveryEvents: Array.isArray(raw.recoveryEvents) ? raw.recoveryEvents.slice(0, 80) : [],
    auditLog: Array.isArray(raw.auditLog) ? raw.auditLog.slice(0, 120) : [],
    ttsMetrics: raw.ttsMetrics && typeof raw.ttsMetrics === 'object' ? raw.ttsMetrics : base.ttsMetrics,
    totals: {
      songsPlayed: Number(raw?.totals?.songsPlayed) || 0,
      breaksAired: Number(raw?.totals?.breaksAired) || 0,
      tracksSkippedOnError: Number(raw?.totals?.tracksSkippedOnError) || 0,
      recoveriesCompleted: Number(raw?.totals?.recoveriesCompleted) || 0,
    },
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
  };
}

export async function getServerRadioHealth(): Promise<RadioHealthStoreData> {
  if (healthMemoryCache && Date.now() - healthMemoryCache.ts < CACHE_TTL_MS) {
    return healthMemoryCache.data;
  }

  let cloudRaw: any = null;
  if (canUseFirebaseAdmin()) {
    try {
      cloudRaw = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const snap = await adminDb.collection(COLLECTION).doc(HEALTH_DOC_ID).get();
          return snap.exists ? snap.data() : null;
        })(),
        5_000,
        null
      );
    } catch {
      cloudRaw = null;
    }
  }

  const localRaw = readLocalJson<RadioHealthStoreData>(getLocalHealthPath());
  const data = sanitizeHealthStore(cloudRaw || localRaw || createEmptyHealthStore());
  healthMemoryCache = { data, ts: Date.now() };
  return data;
}

async function persistRadioHealth(next: RadioHealthStoreData): Promise<RadioHealthStoreData> {
  next.updatedAt = new Date().toISOString();
  // Trim track dictionary cleanly to at most 400 recent entries
  const trackEntries = Object.entries(next.tracks);
  if (trackEntries.length > 400) {
    next.tracks = Object.fromEntries(trackEntries.slice(-400));
  }
  next.recoveryEvents = next.recoveryEvents.slice(0, 80);
  next.auditLog = next.auditLog.slice(0, 120);

  const clean = JSON.parse(JSON.stringify(next)) as RadioHealthStoreData;
  writeLocalJson(getLocalHealthPath(), clean);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COLLECTION).doc(HEALTH_DOC_ID).set(clean, { merge: false });
        })(),
        6_000,
        undefined
      );
    } catch (err) {
      console.warn('[aiRadioStore] Firestore health write warning (saved locally):', err);
    }
  }

  healthMemoryCache = { data: clean, ts: Date.now() };
  return clean;
}

export async function recordServerPlaybackEvent(event: {
  kind: 'success' | 'failure' | 'break-aired' | 'tts-metric';
  stationId?: RadioStationId;
  track?: {
    id: string;
    title: string;
    artistName: string;
    audioUrl: string;
  };
  reason?: string;
  retryAttempts?: number;
  suppressedUntil?: number | null;
  recoveryEvent?: PlaybackRecoveryEvent;
  ttsMetrics?: Partial<TtsMetricsSnapshot>;
}): Promise<RadioHealthStoreData> {
  const run = async (): Promise<RadioHealthStoreData> => {
    const health = await getServerRadioHealth();
    const nowIso = new Date().toISOString();
    const stationId: RadioStationId = event.stationId || 'all-eras';

    if (event.kind === 'break-aired') {
      health.totals.breaksAired += 1;
    } else if (event.kind === 'tts-metric' && event.ttsMetrics) {
      health.ttsMetrics = {
        ...health.ttsMetrics,
        ...event.ttsMetrics,
      };
    } else if (event.track && event.track.id) {
      const existing: TrackPlaybackHealthRecord = health.tracks[event.track.id] || {
        trackId: event.track.id,
        title: event.track.title,
        artistName: event.track.artistName,
        audioUrl: event.track.audioUrl,
        stationId,
        successCount: 0,
        skipCount: 0,
        retryAttempts: 0,
        failureCount: 0,
        lastError: null,
        lastFailedAt: null,
        lastSuccessAt: null,
        suppressedUntil: null,
        manuallyDisabled: false,
        status: 'healthy',
      };

      existing.title = event.track.title || existing.title;
      existing.artistName = event.track.artistName || existing.artistName;
      existing.audioUrl = event.track.audioUrl || existing.audioUrl;
      existing.stationId = stationId;

      if (event.kind === 'success') {
        existing.successCount += 1;
        existing.lastSuccessAt = nowIso;
        if (!existing.manuallyDisabled) {
          existing.suppressedUntil = null;
          existing.status = 'healthy';
        }
        health.totals.songsPlayed += 1;
      } else if (event.kind === 'failure') {
        existing.failureCount += 1;
        existing.skipCount += 1;
        existing.retryAttempts += Math.max(0, Number(event.retryAttempts) || 0);
        existing.lastError = (event.reason || 'Audio playback failed').slice(0, 260);
        existing.lastFailedAt = nowIso;
        if (typeof event.suppressedUntil === 'number') {
          existing.suppressedUntil = event.suppressedUntil;
        }
        if (!existing.manuallyDisabled) {
          existing.status = existing.suppressedUntil && existing.suppressedUntil > Date.now() ? 'suppressed' : 'retrying';
        }
        health.totals.tracksSkippedOnError += 1;
        if (event.recoveryEvent) {
          health.recoveryEvents.unshift(event.recoveryEvent);
          if (event.recoveryEvent.recoveredToTrackId) {
            health.totals.recoveriesCompleted += 1;
          }
        }
      }

      health.tracks[event.track.id] = existing;
    }

    return persistRadioHealth(health);
  };

  // Serialize concurrent telemetry updates (e.g. Song 3 `success` + `break-aired`) so
  // Firestore full-doc writes never overwrite each other's counters!
  const resultPromise = healthWriteQueue.then(run, run);
  healthWriteQueue = resultPromise.catch(() => {});
  return resultPromise;
}

export async function applyAdminHealthAction(params: {
  actorEmail: string;
  action: RadioAdminAuditEntry['action'];
  trackId?: string;
  target?: string;
  detail: string;
}): Promise<RadioHealthStoreData> {
  const health = await getServerRadioHealth();
  const nowIso = new Date().toISOString();

  if (params.trackId && health.tracks[params.trackId]) {
    const rec = health.tracks[params.trackId];
    if (params.action === 'restore-track' || params.action === 'retry-track' || params.action === 'recheck-track') {
      rec.suppressedUntil = null;
      rec.manuallyDisabled = false;
      rec.status = 'healthy';
    } else if (params.action === 'disable-track') {
      rec.manuallyDisabled = true;
      rec.status = 'disabled';
    }
    health.tracks[params.trackId] = rec;
  }

  health.auditLog.unshift({
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowIso,
    actorEmail: params.actorEmail || 'admin@chancetekone.com',
    action: params.action,
    target: params.target || params.trackId || 'station',
    detail: params.detail.slice(0, 260),
  });

  return persistRadioHealth(health);
}

// ── Server-Only OpenAI API Key Vault (NEVER exposed in public config GETs) ───

function cleanApiKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/^["']|["']$/g, '').trim();
  if (!cleaned || cleaned === 'dummy-key-for-build' || cleaned.length < 20) return '';
  return cleaned;
}

function maskApiKey(key: string): string | null {
  if (!key || key.length < 10) return null;
  return `${key.slice(0, 7)}...${key.slice(-4)}`;
}

/**
 * Resolves the active OpenAI API key server-side ONLY:
 * 1. `process.env.OPENAI_API_KEY` (Firebase App Hosting Secret / `.env.local`)
 * 2. Server-only Firestore vault doc (`ai_radio_config/chancellor_openai_secret`)
 */
export async function getResolvedOpenAiApiKey(): Promise<{
  apiKey: string;
  source: 'env' | 'admin-vault' | 'none';
}> {
  const envKey = cleanApiKey(process.env.OPENAI_API_KEY);
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }

  if (secretMemoryCache && Date.now() - secretMemoryCache.ts < 15_000) {
    return secretMemoryCache.apiKey
      ? { apiKey: secretMemoryCache.apiKey, source: 'admin-vault' }
      : { apiKey: '', source: 'none' };
  }

  let cloudKey = '';
  if (canUseFirebaseAdmin()) {
    try {
      const snapData = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const snap = await adminDb.collection(COLLECTION).doc(SECRET_DOC_ID).get();
          return snap.exists ? (snap.data() as any) : null;
        })(),
        5_000,
        null
      );
      cloudKey = cleanApiKey(snapData?.openaiApiKey);
    } catch {
      cloudKey = '';
    }
  }

  const localData = readLocalJson<{ openaiApiKey?: string }>(getLocalSecretPath());
  const localKey = cleanApiKey(localData?.openaiApiKey);
  const resolved = cloudKey || localKey;

  secretMemoryCache = { apiKey: resolved, ts: Date.now() };
  return resolved
    ? { apiKey: resolved, source: 'admin-vault' }
    : { apiKey: '', source: 'none' };
}

export async function getOpenAiKeyStatus(): Promise<OpenAiVoiceStatus> {
  const { apiKey, source } = await getResolvedOpenAiApiKey();
  return {
    configured: Boolean(apiKey),
    source,
    maskedKey: maskApiKey(apiKey),
    llmModel: process.env.OPENAI_MODEL || 'gpt-6.1-terra',
    ttsModel: process.env.OPENAI_TTS_MODEL || 'gpt-audio-1.5',
    whisperModel: 'whisper-1',
  };
}

export async function saveServerOpenAiApiKey(rawKey: string): Promise<OpenAiVoiceStatus> {
  const cleaned = cleanApiKey(rawKey);
  const payload = {
    openaiApiKey: cleaned,
    updatedAt: new Date().toISOString(),
  };

  writeLocalJson(getLocalSecretPath(), payload);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COLLECTION).doc(SECRET_DOC_ID).set(payload, { merge: false });
        })(),
        6_000,
        undefined
      );
    } catch (err) {
      console.warn('[aiRadioStore] Firestore secret vault write warning (saved locally):', err);
    }
  }

  secretMemoryCache = { apiKey: cleaned, ts: Date.now() };
  return getOpenAiKeyStatus();
}
