/**
 * ChanceTEK One AI Internet Radio — Persistent Server Configuration Store
 *
 * Persists Chancellor's broadcast settings, commercial frequency, approved
 * Station Identification commercials, weather/entertainment toggles, and
 * catalog overrides to Firestore (`ai_radio_config/chancellor_neo_soul_rnb`)
 * with atomic local JSON fallback (`.data/ai_radio_config.json`).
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
  RadioCommercialSpot,
} from '@/types/aiRadio';

const COLLECTION = 'ai_radio_config';
const DOC_ID = 'chancellor_neo_soul_rnb';
const CACHE_TTL_MS = 3_000;

let memoryCache: { config: AiRadioConfig; ts: number } | null = null;

function canUseFirebaseAdmin(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      (process.env.FIREBASE_ADMIN_PRIVATE_KEY && process.env.FIREBASE_ADMIN_CLIENT_EMAIL)
  );
}

function getLocalPath(): string {
  return path.join(process.cwd(), '.data', 'ai_radio_config.json');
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

function readLocal(): Partial<AiRadioConfig> | null {
  try {
    const file = getLocalPath();
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<AiRadioConfig>;
  } catch {
    return null;
  }
}

function writeLocal(cfg: AiRadioConfig): void {
  try {
    const dir = path.dirname(getLocalPath());
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const target = getLocalPath();
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf-8');
    fs.renameSync(tmp, target);
  } catch (err) {
    if (!process.env.K_SERVICE) {
      console.warn('[aiRadioStore] Local config write warning:', err);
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

export function sanitizeAiRadioConfig(raw: any, base: AiRadioConfig = DEFAULT_AI_RADIO_CONFIG): AiRadioConfig {
  const input = raw && typeof raw === 'object' ? raw : {};

  const freqRaw = Number(input.commercialFrequency);
  const commercialFrequency = Number.isFinite(freqRaw)
    ? Math.max(1, Math.min(20, Math.round(freqRaw)))
    : base.commercialFrequency;

  const xfadeRaw = Number(input.crossfadeSeconds);
  const crossfadeSeconds = Number.isFinite(xfadeRaw)
    ? Math.max(0, Math.min(10, Math.round(xfadeRaw * 2) / 2))
    : base.crossfadeSeconds;

  const speedRaw = Number(input.chancellorVoiceSpeed);
  const chancellorVoiceSpeed = Number.isFinite(speedRaw)
    ? Math.max(0.82, Math.min(1.12, Math.round(speedRaw * 100) / 100))
    : base.chancellorVoiceSpeed;

  const validVoices: ChancellorVoiceId[] = ['onyx', 'ash', 'echo'];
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

  return JSON.parse(
    JSON.stringify({
      stationName: OFFICIAL_RADIO_IDENTITY.stationName,
      format: OFFICIAL_RADIO_IDENTITY.format,
      hostName: OFFICIAL_RADIO_IDENTITY.hostName,
      tagline: OFFICIAL_RADIO_IDENTITY.tagline,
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
      commercials,
      excludedTrackIds: sanitizeIdList(input.excludedTrackIds, base.excludedTrackIds),
      includedTrackIds: sanitizeIdList(input.includedTrackIds, base.includedTrackIds),
      updatedAt:
        typeof input.updatedAt === 'string' ? input.updatedAt : new Date().toISOString(),
    })
  ) as AiRadioConfig;
}

export async function getServerAiRadioConfig(): Promise<AiRadioConfig> {
  if (memoryCache && Date.now() - memoryCache.ts < CACHE_TTL_MS) {
    return memoryCache.config;
  }

  let cloudRaw: any = null;
  if (canUseFirebaseAdmin()) {
    try {
      cloudRaw = await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          const snap = await adminDb.collection(COLLECTION).doc(DOC_ID).get();
          return snap.exists ? snap.data() : null;
        })(),
        6_000,
        null
      );
    } catch {
      cloudRaw = null;
    }
  }

  const localRaw = readLocal();
  const chosen = cloudRaw || localRaw || DEFAULT_AI_RADIO_CONFIG;
  const sanitized = sanitizeAiRadioConfig(chosen, DEFAULT_AI_RADIO_CONFIG);
  memoryCache = { config: sanitized, ts: Date.now() };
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

  writeLocal(next);

  if (canUseFirebaseAdmin()) {
    try {
      await withTimeout(
        (async () => {
          const { adminDb } = await getFirebaseAdmin();
          await adminDb.collection(COLLECTION).doc(DOC_ID).set(next, { merge: false });
        })(),
        8_000,
        undefined
      );
    } catch (err) {
      console.warn('[aiRadioStore] Firestore config write warning (saved locally):', err);
    }
  }

  memoryCache = { config: next, ts: Date.now() };
  return next;
}

