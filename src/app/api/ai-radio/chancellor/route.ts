import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getOpenAIClient, AI_CONFIG } from '@/lib/openai/config';
import { getServerAiRadioConfig } from '@/lib/server/aiRadioStore';
import {
  ChancellorVoiceId,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  RadioStationId,
  VerifiedEntertainmentHeadline,
  VerifiedWeatherReport,
} from '@/types/aiRadio';
import { formatLiveWelcomeScript } from '@/lib/radio/chancellorCatalogIntelligence';
import {
  emitWyresTraceAsync,
  generateWyresId,
  tracedOpenAITts,
} from '@/lib/telemetry/wyres';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

/**
 * Chancellor's Signature Vocal Identity Directions (for gpt-4o-mini-tts)
 * Cool, calm, confident Black male urban radio DJ — deep, warm, silky-smooth vocal delivery.
 */
const CHANCELLOR_VOICE_INSTRUCTIONS = [
  'Speak as Chancellor, a charismatic, cool, calm, and confident Black male urban radio DJ hosting ChanceTEK One AI Internet Radio (Neo Soul and R&B).',
  'Deliver with a deep, warm, silky-smooth baritone resonance, articulate pronunciation, and relaxed conversational pacing.',
  'Maintain premium commercial voiceover polish and sophisticated late-night Neo Soul FM radio presence.',
  'Pronounce artist names, song titles, and station branding clearly with smooth transitions between sentences.',
  'Never sound robotic, rushed, overly excited, or overly theatrical. Keep phrasing smooth, effortless, and authentic.',
].join(' ');

const STATION_ID_LINES = [
  "You're listening to ChanceTEK One AI Internet Radio.",
  'This is Chancellor, keeping the music flowing.',
  'Where Neo Soul meets the algorithm.',
  'Stay tuned. More soulful sounds are on the way.',
];

// In-memory TTS audio cache (saves latency & API cost for recurring station IDs and approved welcomes)
const ttsAudioCache = new Map<string, { audioUrl: string; createdAt: number }>();
const MAX_AUDIO_CACHE_ITEMS = 60;

// Soft hourly protection ceiling (generous enough for continuous radio breaks + intros)
const MAX_CHANCELLOR_TTS_PER_HOUR = 80;
const rateState = { count: 0, windowStart: Date.now() };
let songIntroCounter = 0;
let stationIdCounter = 0;

function allowTtsRequest(): boolean {
  const now = Date.now();
  if (now - rateState.windowStart > 60 * 60 * 1000) {
    rateState.count = 0;
    rateState.windowStart = now;
  }
  if (rateState.count >= MAX_CHANCELLOR_TTS_PER_HOUR) return false;
  rateState.count += 1;
  return true;
}

function buildWeatherSpeech(weather: VerifiedWeatherReport): string {
  const periodLabel =
    weather.timeOfDay === 'morning'
      ? 'morning'
      : weather.timeOfDay === 'afternoon'
        ? 'afternoon'
        : weather.timeOfDay === 'evening'
          ? 'evening'
          : 'night';

  const parts: string[] = [
    `Before we get back to the music, here's a quick weather update for ${weather.locationLabel}.`,
    `It's currently ${weather.temperatureF} degrees with ${weather.condition}.`,
  ];
  if (weather.precipitationText) {
    parts.push(`Expect ${weather.precipitationText}.`);
  }
  if (weather.highF !== null && weather.lowF !== null) {
    parts.push(`Today's forecast calls for a high near ${weather.highF} and a low around ${weather.lowF}.`);
  }
  parts.push(
    `A smooth ${periodLabel} to sit back, relax, and enjoy Neo Soul and R&B on ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}.`
  );
  return parts.join(' ');
}

function buildEntertainmentSpeech(item: VerifiedEntertainmentHeadline): string {
  const cleanTitle = item.title.replace(/\.+$/, '');
  return `In music and entertainment news from ${item.source}: ${cleanTitle}.`;
}

type ChancellorSegmentType =
  | 'station-welcome'
  | 'song-intro'
  | 'station-id'
  | 'commercial-break'
  | 'recovery'
  | 'preview-voice';

function buildChancellorScript(params: {
  segmentType: ChancellorSegmentType;
  welcomeTemplate?: string;
  stationId?: RadioStationId;
  customScript?: string;
  commercialScript?: string;
  commercialIntroOnly?: boolean;
  upcomingTrack?: { title: string; artistName: string; albumTitle?: string; genre?: string };
  previousTrack?: { title: string; artistName: string };
  weather?: VerifiedWeatherReport | null;
  entertainment?: VerifiedEntertainmentHeadline | null;
}): string {
  const station = getRadioStationDefinition(params.stationId || 'all-eras');
  const stationPhrase =
    station.id === 'all-eras'
      ? OFFICIAL_RADIO_IDENTITY.stationNameTitle
      : `${OFFICIAL_RADIO_IDENTITY.stationNameTitle}, ${station.name}`;

  if (params.customScript && params.customScript.trim()) {
    if (params.segmentType === 'station-welcome' && params.upcomingTrack) {
      return formatLiveWelcomeScript({
        template: params.customScript.trim(),
        upcomingTrack: params.upcomingTrack,
        station,
      });
    }
    return params.customScript.trim();
  }

  if (params.segmentType === 'station-welcome') {
    return formatLiveWelcomeScript({
      template: params.welcomeTemplate || OFFICIAL_RADIO_IDENTITY.initialWelcomeScript,
      upcomingTrack: params.upcomingTrack || null,
      station,
    });
  }

  if (params.segmentType === 'recovery') {
    return "We're experiencing a brief interruption. Stay with me while I get the music flowing again.";
  }

  if (params.segmentType === 'station-id') {
    const line = STATION_ID_LINES[stationIdCounter % STATION_ID_LINES.length];
    stationIdCounter += 1;
    if (station.id !== 'all-eras') {
      return `${line} You're tuned to ${station.name}.`;
    }
    return line;
  }

  if (params.segmentType === 'song-intro') {
    const next = params.upcomingTrack;
    const prev = params.previousTrack;
    const variant = songIntroCounter % 5;
    songIntroCounter += 1;

    if (!next) {
      return `You're locked in to ${stationPhrase}. I'm Chancellor, keeping the Neo Soul and R&B flowing.`;
    }

    if (prev && prev.title !== next.title && variant === 0) {
      return `That was '${prev.title}' from ${prev.artistName}. Let's ease into the vibe with '${next.title}' by ${next.artistName}.`;
    }
    if (variant === 1) {
      return `Coming up next, we have another smooth selection. Stay right here with Chancellor — here's '${next.title}' by ${next.artistName}.`;
    }
    if (variant === 2) {
      return `Keeping the soul alive on ${stationPhrase}, here's '${next.title}' from ${next.artistName}.`;
    }
    if (variant === 3) {
      return `You're listening to ChanceTEK One, where Neo Soul meets the algorithm. Up next: ${next.artistName} with '${next.title}'.`;
    }
    return `Let's keep the mood silky smooth. This is Chancellor spinning '${next.title}' by ${next.artistName}.`;
  }

  if (params.segmentType === 'commercial-break') {
    const segments: string[] = [];

    if (params.commercialIntroOnly) {
      segments.push(
        `We'll be right back with more Neo Soul and R&B on ${stationPhrase}. Stay locked in with Chancellor.`
      );
    } else if (params.commercialScript) {
      segments.push(params.commercialScript.trim());
    }

    if (params.weather && params.weather.available) {
      segments.push(buildWeatherSpeech(params.weather));
    }

    if (params.entertainment && params.entertainment.title) {
      segments.push(buildEntertainmentSpeech(params.entertainment));
    }

    if (!params.commercialIntroOnly && params.upcomingTrack) {
      segments.push(
        `Now let's get right back to the music — here's ${params.upcomingTrack.artistName} with '${params.upcomingTrack.title}'.`
      );
    }

    return segments.join(' ');
  }

  return OFFICIAL_RADIO_IDENTITY.primaryBranding;
}

async function synthesizeChancellorVoice(
  script: string,
  voice: ChancellorVoiceId,
  speed: number,
  traceId: string,
  parentRunId: string,
  regenerate = false
): Promise<{ audioUrl: string | null; modelUsed: string; fromCache?: boolean; ttsError?: string }> {
  const cleanInput = script.trim().slice(0, 740);
  if (!cleanInput) return { audioUrl: null, modelUsed: 'none' };

  const cacheKey = crypto
    .createHash('sha1')
    .update(`${voice}|${speed}|${cleanInput}`)
    .digest('hex');

  if (!regenerate) {
    const cached = ttsAudioCache.get(cacheKey);
    if (cached) {
      return { audioUrl: cached.audioUrl, modelUsed: 'cache', fromCache: true };
    }
  } else {
    ttsAudioCache.delete(cacheKey);
  }

  const sanitizedKey = (process.env.OPENAI_API_KEY || '').replace(/^["']|["']$/g, '').trim();
  if (!sanitizedKey || sanitizedKey === 'dummy-key-for-build') {
    return {
      audioUrl: null,
      modelUsed: 'unconfigured',
      ttsError: 'OPENAI_API_KEY is not set in runtime environment — using browser voice fallback.',
    };
  }

  if (!allowTtsRequest()) {
    return {
      audioUrl: null,
      modelUsed: 'rate-limited',
      ttsError: 'Hourly TTS limit reached — using browser voice fallback.',
    };
  }

  const openai = getOpenAIClient();

  // Attempt 1: gpt-4o-mini-tts with full vocal-direction instructions for Chancellor's signature delivery
  const attempts: Array<{
    model: string;
    voice: string;
    instructions?: string;
    speed?: number;
  }> = [
      {
        model: 'gpt-4o-mini-tts',
        voice,
        instructions: CHANCELLOR_VOICE_INSTRUCTIONS,
        speed,
      },
      {
        model: 'tts-1-hd',
        voice: voice === 'ash' ? 'onyx' : voice,
        speed,
      },
      {
        model: AI_CONFIG.ttsModel || 'tts-1',
        voice: 'onyx',
        speed,
      },
    ];

  let lastError = '';
  for (const attempt of attempts) {
    try {
      const buffer = await tracedOpenAITts(
        openai,
        {
          model: attempt.model,
          voice: attempt.voice,
          input: cleanInput,
          ...(attempt.instructions ? { instructions: attempt.instructions } : {}),
          ...(attempt.speed ? { speed: attempt.speed } : {}),
        },
        {
          name: 'ai-radio:chancellor-voice',
          feature: 'chancetek-ai-internet-radio',
          traceId,
          parentRunId,
          tags: ['ai-radio', 'chancellor', attempt.model],
          metadata: { voice: attempt.voice, speed: attempt.speed },
        }
      );

      const audioUrl = `data:audio/mpeg;base64,${buffer.toString('base64')}`;
      if (ttsAudioCache.size >= MAX_AUDIO_CACHE_ITEMS) {
        const oldestKey = ttsAudioCache.keys().next().value;
        if (oldestKey) ttsAudioCache.delete(oldestKey);
      }
      ttsAudioCache.set(cacheKey, { audioUrl, createdAt: Date.now() });
      return { audioUrl, modelUsed: attempt.model, fromCache: false };
    } catch (err: any) {
      lastError = err?.message || String(err);
      console.warn(`[Chancellor TTS] Model ${attempt.model} fallback:`, lastError);
    }
  }

  return { audioUrl: null, modelUsed: 'fallback-text', ttsError: lastError || 'TTS synthesis unavailable.' };
}

/**
 * POST /api/ai-radio/chancellor
 * Synthesizes Chancellor's signature broadcast segments (Welcome, Song Intro, Station ID,
 * Commercial Break with optional verified Weather & Entertainment updates, Recovery, or Admin Preview).
 */
export async function POST(request: NextRequest) {
  const runId = generateWyresId('wyr_chancellor');
  const startedMs = Date.now();
  const startTime = new Date(startedMs).toISOString();

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE });
    }

    const cfg = await getServerAiRadioConfig();
    const segmentType: ChancellorSegmentType = body.segmentType || 'station-welcome';
    const isAdminPreview = segmentType === 'preview-voice' || Boolean(body.isPreview);

    // Respect global administrator station offline control for live broadcasts
    if (!isAdminPreview && !cfg.stationEnabled) {
      return NextResponse.json(
        {
          ok: true,
          stationOffline: true,
          script: cfg.stationOfflineMessage,
          audioUrl: null,
          modelUsed: 'station-offline',
          ttsEnabled: cfg.ttsEnabled,
        },
        { headers: NO_STORE }
      );
    }

    const script = buildChancellorScript({
      segmentType,
      welcomeTemplate: cfg.welcomeScript,
      stationId: body.stationId,
      customScript: typeof body.script === 'string' ? body.script : undefined,
      commercialScript: typeof body.commercialScript === 'string' ? body.commercialScript : undefined,
      commercialIntroOnly: Boolean(body.commercialIntroOnly),
      upcomingTrack: body.upcomingTrack,
      previousTrack: body.previousTrack,
      weather: body.weather || null,
      entertainment: body.entertainment || null,
    });

    const validVoices: ChancellorVoiceId[] = ['onyx', 'ash', 'echo'];
    const voice: ChancellorVoiceId =
      isAdminPreview && validVoices.includes(body.voiceOverride)
        ? body.voiceOverride
        : cfg.chancellorVoice || 'onyx';

    const speedOverrideNum = Number(body.speedOverride);
    const speed =
      isAdminPreview && Number.isFinite(speedOverrideNum)
        ? Math.max(0.82, Math.min(1.12, speedOverrideNum))
        : cfg.chancellorVoiceSpeed || 0.94;

    // Respect TTS Enabled / Disabled control for live broadcasts (admin previews still work)
    if (!isAdminPreview && !cfg.ttsEnabled) {
      return NextResponse.json(
        {
          ok: true,
          script,
          audioUrl: null,
          voice,
          speed,
          modelUsed: 'tts-disabled',
          ttsEnabled: false,
          host: OFFICIAL_RADIO_IDENTITY.hostName,
          station: OFFICIAL_RADIO_IDENTITY.stationName,
        },
        { headers: NO_STORE }
      );
    }

    const { audioUrl, modelUsed, fromCache, ttsError } = await synthesizeChancellorVoice(
      script,
      voice,
      speed,
      runId,
      runId,
      Boolean(body.regenerate)
    );

    emitWyresTraceAsync({
      id: runId,
      traceId: runId,
      name: `ai-radio:chancellor:${segmentType}`,
      runType: 'agent',
      provider: 'chancetek-ai-radio',
      model: modelUsed,
      category: 'radio_ai',
      feature: 'chancetek-ai-internet-radio',
      startTime,
      endTime: new Date().toISOString(),
      latencyMs: Date.now() - startedMs,
      input: { segmentType, voice, speed, isAdminPreview, stationId: body.stationId || 'all-eras' },
      output: { script, hasAudio: Boolean(audioUrl), modelUsed, fromCache: Boolean(fromCache), ttsError: ttsError || null },
      tags: ['ai-radio', 'chancellor', segmentType],
    });

    return NextResponse.json(
      {
        ok: true,
        script,
        audioUrl,
        voice,
        speed,
        modelUsed,
        fromCache: Boolean(fromCache),
        ttsEnabled: cfg.ttsEnabled,
        ...(ttsError ? { ttsError } : {}),
        host: OFFICIAL_RADIO_IDENTITY.hostName,
        station: OFFICIAL_RADIO_IDENTITY.stationName,
      },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    console.error('[/api/ai-radio/chancellor] Error:', err);
    return NextResponse.json(
      { ok: false, audioUrl: null, script: '', error: err?.message || 'Chancellor broadcast error' },
      { status: 500, headers: NO_STORE }
    );
  }
}
