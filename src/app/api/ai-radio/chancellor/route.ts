import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import type OpenAI from 'openai';
import { AI_CONFIG, createOpenAIClientWithKey } from '@/lib/openai/config';
import {
  getResolvedOpenAiApiKey,
  getServerAiRadioConfig,
} from '@/lib/server/aiRadioStore';
import {
  ChancellorVoiceId,
  CommercialDailyBriefingPayload,
  getRadioStationDefinition,
  OFFICIAL_RADIO_IDENTITY,
  RadioStationId,
  VerifiedEntertainmentHeadline,
  VerifiedWeatherReport,
} from '@/types/aiRadio';
import { formatLiveWelcomeScript } from '@/lib/radio/chancellorCatalogIntelligence';
import {
  buildDailyBriefingSpeech,
  shouldIncludeDailyBriefingInBreak,
} from '@/lib/radio/dailyBriefingFormatter';
import { getServerAutoCommercialDailyBriefing } from '@/lib/server/dailyBriefingService';
import { masterBroadcastWavBuffer } from '@/lib/radio/broadcastAudioMastering';
import { GUEST_RADIO_SIGNUP_ANNOUNCEMENT } from '@/lib/auth/guestPreviewGate';
import {
  emitWyresTraceAsync,
  generateWyresId,
  tracedOpenAIChatCompletion,
  tracedOpenAITts,
} from '@/lib/telemetry/wyres';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

/**
 * Chancellor's Signature Studio Vocal Direction (for OpenAI gpt-audio-1.5 / gpt-4o-mini-tts)
 * Smooth, deep, warm Black male urban FM radio DJ — cool and silky with a slightly upbeat,
 * feel-good evening-drive groove and inviting smile in his voice.
 */
const CHANCELLOR_VOICE_INSTRUCTIONS = [
  'Speak as Chancellor, a charismatic, warm, smooth Black male urban FM radio DJ hosting ChanceTEK One AI Internet Radio (Neo Soul and R&B).',
  'Voice quality: deep, rich, silky-smooth baritone with an effortlessly upbeat, feel-good groove — cool and polished, yet slightly lively, bright, and smiling in your delivery, like prime-time evening Neo Soul and R&B radio.',
  'Pacing and phrasing: crisp, rhythmic, confident, and naturally buoyant — never sleepy, monotone, sluggish, or dragging. Take clean natural breaths and pronounce artist names, song titles, and ChanceTEK One branding clearly.',
  'Style: premium contemporary urban commercial voiceover polish. Never sound robotic, metallic, stiff, or like a shouty TV announcer. Keep every commercial, station ID, and song handoff smooth, warm, slightly upbeat, and full of inviting positive energy.',
].join(' ');

const STATION_ID_LINES = [
  "You're listening to ChanceTEK One AI Internet Radio.",
  'This is Chancellor, keeping the music flowing.',
  'Where Neo Soul meets the algorithm.',
  'Stay tuned. More soulful sounds are on the way.',
];

// In-memory TTS audio cache (instant zero-latency replay for recurring commercials & station IDs)
const ttsAudioCache = new Map<string, { audioUrl: string; modelUsed: string; createdAt: number }>();
const MAX_AUDIO_CACHE_ITEMS = 90;

// Generous hourly ceiling for continuous 24/7 radio commercials + intros + admin auditions
const MAX_CHANCELLOR_TTS_PER_HOUR = 180;
const rateState = { count: 0, windowStart: Date.now() };
let songIntroCounter = 0;
let stationIdCounter = 0;
let serverAutoCommercialCounter = 0;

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
  | 'guest-signup-gate'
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
  dailyBriefing?: CommercialDailyBriefingPayload | null;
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

  if (params.segmentType === 'guest-signup-gate') {
    return GUEST_RADIO_SIGNUP_ANNOUNCEMENT;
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

    const dailyBriefingSpeech = buildDailyBriefingSpeech(params.dailyBriefing);
    if (dailyBriefingSpeech) {
      // Keep daily-briefing commercial breaks crisp & broadcast-paced (~20s, zero TTS timeout):
      // station commercial + live Markets, Crypto & National Current Events + next song handoff.
      segments.push(dailyBriefingSpeech);
    } else {
      if (params.weather && params.weather.available) {
        segments.push(buildWeatherSpeech(params.weather));
      }

      if (params.entertainment && params.entertainment.title) {
        segments.push(buildEntertainmentSpeech(params.entertainment));
      }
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

/**
 * Uses OpenAI `gpt-6.1-terra` (with automatic `gpt-5.4-mini` fallback) to give dynamic live DJ
 * song introductions natural, unhurried, human spoken rhythm while keeping approved verbatim
 * commercials & admin welcome scripts untouched.
 */
async function craftDynamicIntroWithTerra(params: {
  openai: OpenAI;
  baseScript: string;
  segmentType: ChancellorSegmentType;
  stationName: string;
  upcomingTrack?: { title: string; artistName: string; albumTitle?: string; genre?: string };
  previousTrack?: { title: string; artistName: string };
  traceId: string;
  parentRunId: string;
}): Promise<{ script: string; llmModelUsed: string | null }> {
  // Only rewrite dynamic song-intros; approved commercials, welcomes & weather stay strictly verbatim!
  if (params.segmentType !== 'song-intro' || !params.upcomingTrack) {
    return { script: params.baseScript, llmModelUsed: null };
  }

  const candidateModels = Array.from(
    new Set([AI_CONFIG.defaultModel || 'gpt-6.1-terra', AI_CONFIG.fallbackModel || 'gpt-5.4-mini'])
  );

  for (const model of candidateModels) {
    try {
      const isReasoning =
        model.toLowerCase().startsWith('gpt-5') || model.toLowerCase().startsWith('gpt-6');
      const completionParams: any = {
        model,
        max_completion_tokens: 90,
        messages: [
          {
            role: 'system',
            content:
              'You write smooth, charismatic, slightly upbeat Black male urban FM radio DJ lines for Chancellor on ChanceTEK One AI Internet Radio (Neo Soul / R&B). Write 1 to 2 lively, warm spoken sentences (under 32 words) with natural rhythmic groove and zero cheesy clichés. Always include the exact upcoming song title and artist name provided. Return ONLY the spoken line with no quotes or stage directions.',
          },
          {
            role: 'user',
            content: [
              `Station: ${params.stationName}`,
              params.previousTrack
                ? `Previous song: "${params.previousTrack.title}" by ${params.previousTrack.artistName}`
                : null,
              `Upcoming song: "${params.upcomingTrack.title}" by ${params.upcomingTrack.artistName}`,
              `Reference tone: ${params.baseScript}`,
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
      };
      if (isReasoning) {
        completionParams.reasoning_effort = 'none';
      }

      const completion = await tracedOpenAIChatCompletion(params.openai, completionParams, {
        name: 'ai-radio:chancellor:terra-script',
        feature: 'chancetek-ai-internet-radio',
        category: 'radio_ai',
        traceId: params.traceId,
        parentRunId: params.parentRunId,
        tags: ['ai-radio', 'chancellor', model],
      });

      const line = completion?.choices?.[0]?.message?.content?.trim().replace(/^["']|["']$/g, '');
      if (
        line &&
        line.length >= 20 &&
        line.length <= 320 &&
        line.toLowerCase().includes(params.upcomingTrack.artistName.toLowerCase())
      ) {
        return { script: line, llmModelUsed: model };
      }
    } catch (err: any) {
      console.warn(`[Chancellor Terra Script] ${model} fallback:`, err?.message || err);
    }
  }

  return { script: params.baseScript, llmModelUsed: null };
}

function mapToHdFallbackVoice(voice: ChancellorVoiceId): 'onyx' | 'echo' {
  if (voice === 'echo') return 'echo';
  return 'onyx';
}

async function synthesizeChancellorVoice(
  openai: OpenAI | null,
  apiKeySource: 'env' | 'admin-vault' | 'none',
  script: string,
  voice: ChancellorVoiceId,
  speed: number,
  traceId: string,
  parentRunId: string,
  regenerate = false,
  segmentType: ChancellorSegmentType = 'station-welcome'
): Promise<{ audioUrl: string | null; modelUsed: string; fromCache?: boolean; ttsError?: string }> {
  const cleanInput = script.trim().slice(0, 1250);
  if (!cleanInput) return { audioUrl: null, modelUsed: 'none' };

  // Full multi-part commercial breaks & guest sign-up announcements route directly through
  // OpenAI's fast steerable `gpt-4o-mini-tts` (~2s instead of 13–18s) so they ALWAYS play audibly!
  const preferFastSteerableTts =
    segmentType === 'commercial-break' ||
    segmentType === 'guest-signup-gate' ||
    cleanInput.length > 340;

  const cacheKey = crypto
    .createHash('sha1')
    .update(`v6-broadcast-wav|${preferFastSteerableTts ? 'tts' : AI_CONFIG.studioAudioModel}|${voice}|${speed}|${cleanInput}`)
    .digest('hex');

  if (!regenerate) {
    const cached = ttsAudioCache.get(cacheKey);
    if (cached) {
      return { audioUrl: cached.audioUrl, modelUsed: `${cached.modelUsed} (cached)`, fromCache: true };
    }
  } else {
    ttsAudioCache.delete(cacheKey);
  }

  if (!openai || apiKeySource === 'none') {
    return {
      audioUrl: null,
      modelUsed: 'unconfigured',
      ttsError:
        'OpenAI API key is not configured on the server yet. Add your OpenAI API key in Admin → AI Radio → OpenAI Studio Voice Connection (or Firebase App Hosting OPENAI_API_KEY) to enable Chancellor’s smooth human studio voice.',
    };
  }

  if (!allowTtsRequest()) {
    return {
      audioUrl: null,
      modelUsed: 'rate-limited',
      ttsError: 'Hourly OpenAI TTS limit reached — try again shortly.',
    };
  }

  const hdVoice = mapToHdFallbackVoice(voice);
  let lastError = '';

  const storeInCache = (audioUrl: string, modelUsed: string) => {
    if (ttsAudioCache.size >= MAX_AUDIO_CACHE_ITEMS) {
      const oldestKey = ttsAudioCache.keys().next().value;
      if (oldestKey) ttsAudioCache.delete(oldestKey);
    }
    ttsAudioCache.set(cacheKey, { audioUrl, modelUsed, createdAt: Date.now() });
  };

  const trySpeechEndpointModels = async (
    attempts: Array<{
      model: string;
      voice: string;
      instructions?: string;
      speed?: number;
      timeoutMs: number;
    }>
  ): Promise<{ audioUrl: string; modelUsed: string } | null> => {
    for (const attempt of attempts) {
      try {
        const rawBuffer = await tracedOpenAITts(
          openai,
          {
            model: attempt.model,
            voice: attempt.voice,
            input: cleanInput,
            response_format: 'wav',
            ...(attempt.instructions ? { instructions: attempt.instructions } : {}),
            ...(attempt.speed ? { speed: attempt.speed } : {}),
          },
          {
            name: 'ai-radio:chancellor-voice',
            feature: 'chancetek-ai-internet-radio',
            traceId,
            parentRunId,
            tags: ['ai-radio', 'chancellor', attempt.model, attempt.voice, segmentType, 'broadcast-wav'],
            metadata: { voice: attempt.voice, speed: attempt.speed, apiKeySource, segmentType, format: 'wav' },
          },
          { timeout: attempt.timeoutMs, maxRetries: 0 }
        );

        if (rawBuffer && rawBuffer.length > 200) {
          const isWav = rawBuffer.length >= 44 && rawBuffer.toString('ascii', 0, 4) === 'RIFF';
          const mastered = isWav ? masterBroadcastWavBuffer(rawBuffer) : rawBuffer;
          const mime = isWav ? 'audio/wav' : 'audio/mpeg';
          const audioUrl = `data:${mime};base64,${mastered.toString('base64')}`;
          storeInCache(audioUrl, attempt.model);
          return { audioUrl, modelUsed: attempt.model };
        }
        lastError = `${attempt.model} returned empty audio buffer.`;
      } catch (err: any) {
        lastError = err?.message || String(err);
        console.warn(`[Chancellor TTS] Model ${attempt.model} (${attempt.voice}) fallback:`, lastError);
      }
    }
    return null;
  };

  const tryMultimodalAudioModels = async (
    timeoutMs: number
  ): Promise<{ audioUrl: string; modelUsed: string } | null> => {
    const audioCompletionModels = Array.from(
      new Set([
        AI_CONFIG.studioAudioModel || 'gpt-audio-1.5',
        AI_CONFIG.studioAudioFallbackModel || 'gpt-audio-mini',
      ])
    ).filter((m) => m && !m.startsWith('gpt-4o-mini-tts') && !m.startsWith('tts-'));

    const paceNote =
      speed <= 0.9
        ? 'Deliver at a relaxed, smooth pace with subtle warmth.'
        : speed >= 1.04
          ? 'Deliver at an energetic, crisp, upbeat groove.'
          : 'Deliver with a smooth, slightly upbeat, warm rhythmic groove and an engaging smile in your voice — lively and magnetic without ever rushing or shouting.';

    for (const audioModel of audioCompletionModels) {
      try {
        const completion = await tracedOpenAIChatCompletion(
          openai,
          {
            model: audioModel,
            modalities: ['text', 'audio'],
            audio: { voice, format: 'wav' },
            messages: [
              {
                role: 'system',
                content: `${CHANCELLOR_VOICE_INSTRUCTIONS} ${paceNote} Read the user's exact broadcast script aloud word-for-word without adding, omitting, or changing any words, intros, or commentary.`,
              },
              {
                role: 'user',
                content: cleanInput,
              },
            ],
          },
          {
            name: 'ai-radio:chancellor-voice',
            feature: 'chancetek-ai-internet-radio',
            category: 'voice_ai',
            traceId,
            parentRunId,
            tags: ['ai-radio', 'chancellor', audioModel, voice, segmentType],
            metadata: { voice, speed, apiKeySource, mode: 'multimodal-audio', segmentType },
          },
          { timeout: timeoutMs, maxRetries: 0 }
        );

        const base64Audio: string | undefined = completion?.choices?.[0]?.message?.audio?.data;
        if (base64Audio && base64Audio.length > 200) {
          const rawBuf = Buffer.from(base64Audio, 'base64');
          const isWav = rawBuf.length >= 44 && rawBuf.toString('ascii', 0, 4) === 'RIFF';
          const mastered = isWav ? masterBroadcastWavBuffer(rawBuf) : rawBuf;
          const mime = isWav ? 'audio/wav' : 'audio/mpeg';
          const audioUrl = `data:${mime};base64,${mastered.toString('base64')}`;
          storeInCache(audioUrl, audioModel);
          return { audioUrl, modelUsed: audioModel };
        }
        lastError = `${audioModel} returned no audio payload.`;
      } catch (err: any) {
        lastError = err?.message || String(err);
        console.warn(`[Chancellor Studio Audio] Model ${audioModel} (${voice}) fallback:`, lastError);
      }
    }
    return null;
  };

  const speechAttempts = [
    {
      model: AI_CONFIG.ttsModel || 'gpt-4o-mini-tts',
      voice,
      instructions: CHANCELLOR_VOICE_INSTRUCTIONS,
      speed,
      timeoutMs: 18_000,
    },
    {
      model: AI_CONFIG.ttsHdFallbackModel || 'tts-1-hd',
      voice: hdVoice,
      speed,
      timeoutMs: 14_000,
    },
    {
      model: AI_CONFIG.ttsLegacyModel || 'tts-1',
      voice: 'onyx',
      speed,
      timeoutMs: 12_000,
    },
  ];

  if (preferFastSteerableTts) {
    // Commercial breaks & longer scripts: ultra-fast ~2s steerable studio TTS FIRST (zero timeout!),
    // falling back to multimodal gpt-audio-1.5 if ever needed.
    const fastHit = await trySpeechEndpointModels(speechAttempts);
    if (fastHit) return { ...fastHit, fromCache: false };

    const multimodalHit = await tryMultimodalAudioModels(14_000);
    if (multimodalHit) return { ...multimodalHit, fromCache: false };
  } else {
    // Concise welcomes, station IDs & song intros: gpt-audio-1.5 with strict 8.5s bound,
    // immediately falling back to ~1.5s gpt-4o-mini-tts / tts-1-hd / tts-1.
    const multimodalHit = await tryMultimodalAudioModels(8_500);
    if (multimodalHit) return { ...multimodalHit, fromCache: false };

    const fastHit = await trySpeechEndpointModels(speechAttempts);
    if (fastHit) return { ...fastHit, fromCache: false };
  }

  return { audioUrl: null, modelUsed: 'fallback-text', ttsError: lastError || 'OpenAI TTS synthesis unavailable.' };
}

/**
 * POST /api/ai-radio/chancellor
 * Synthesizes Chancellor's signature calm, smooth Black male DJ studio voice across all
 * commercials, station welcomes, song intros, station IDs, weather/news & recovery segments
 * powered by OpenAI gpt-6.1-terra + gpt-4o-mini-tts / tts-1-hd.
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

    const [cfg, resolvedKey] = await Promise.all([
      getServerAiRadioConfig(),
      getResolvedOpenAiApiKey(),
    ]);

    const segmentType: ChancellorSegmentType = body.segmentType || 'station-welcome';
    const isAdminPreview = segmentType === 'preview-voice' || Boolean(body.isPreview);

    if (!isAdminPreview && !cfg.stationEnabled) {
      return NextResponse.json(
        {
          ok: true,
          stationOffline: true,
          script: cfg.stationOfflineMessage,
          audioUrl: null,
          modelUsed: 'station-offline',
          ttsEnabled: cfg.ttsEnabled,
          openaiConfigured: Boolean(resolvedKey.apiKey),
        },
        { headers: NO_STORE }
      );
    }

    let resolvedDailyBriefing: CommercialDailyBriefingPayload | null = null;
    if (segmentType === 'commercial-break' && !body.commercialIntroOnly && !body.script) {
      if (body.dailyBriefing === false) {
        resolvedDailyBriefing = null;
      } else if (body.dailyBriefing && typeof body.dailyBriefing === 'object') {
        resolvedDailyBriefing = body.dailyBriefing as CommercialDailyBriefingPayload;
      } else {
        // Server-side auto-injection for cached mobile PWAs or callers that did not pre-fetch dailyBriefing:
        // automatically includes live Stock Market, Crypto & National Current Events on alternating breaks!
        serverAutoCommercialCounter += 1;
        if (shouldIncludeDailyBriefingInBreak(serverAutoCommercialCounter)) {
          resolvedDailyBriefing = await getServerAutoCommercialDailyBriefing();
        }
      }
    }

    const baseScript = buildChancellorScript({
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
      dailyBriefing: resolvedDailyBriefing,
    });

    const validVoices: ChancellorVoiceId[] = ['cedar', 'onyx', 'ash', 'ballad', 'verse', 'echo'];
    const voice: ChancellorVoiceId =
      isAdminPreview && validVoices.includes(body.voiceOverride)
        ? body.voiceOverride
        : cfg.chancellorVoice || 'cedar';

    const speedOverrideNum = Number(body.speedOverride);
    const speed =
      isAdminPreview && Number.isFinite(speedOverrideNum)
        ? Math.max(0.82, Math.min(1.15, speedOverrideNum))
        : cfg.chancellorVoiceSpeed || 0.98;

    if (!isAdminPreview && !cfg.ttsEnabled) {
      return NextResponse.json(
        {
          ok: true,
          script: baseScript,
          audioUrl: null,
          voice,
          speed,
          modelUsed: 'tts-disabled',
          ttsEnabled: false,
          openaiConfigured: Boolean(resolvedKey.apiKey),
          host: OFFICIAL_RADIO_IDENTITY.hostName,
          station: OFFICIAL_RADIO_IDENTITY.stationName,
        },
        { headers: NO_STORE }
      );
    }

    const openai = resolvedKey.apiKey ? createOpenAIClientWithKey(resolvedKey.apiKey) : null;
    const stationDef = getRadioStationDefinition(body.stationId || 'all-eras');

    // Use GPT-6.1-terra to polish dynamic DJ intros into smooth, natural human radio speech
    let finalScript = baseScript;
    let llmModelUsed: string | null = null;
    if (openai && segmentType === 'song-intro' && !body.script) {
      const crafted = await craftDynamicIntroWithTerra({
        openai,
        baseScript,
        segmentType,
        stationName: stationDef.name,
        upcomingTrack: body.upcomingTrack,
        previousTrack: body.previousTrack,
        traceId: runId,
        parentRunId: runId,
      });
      finalScript = crafted.script;
      llmModelUsed = crafted.llmModelUsed;
    }

    const { audioUrl, modelUsed, fromCache, ttsError } = await synthesizeChancellorVoice(
      openai,
      resolvedKey.source,
      finalScript,
      voice,
      speed,
      runId,
      runId,
      Boolean(body.regenerate),
      segmentType
    );

    emitWyresTraceAsync({
      id: runId,
      traceId: runId,
      name: `ai-radio:chancellor:${segmentType}`,
      runType: 'agent',
      provider: 'openai',
      model: modelUsed,
      category: 'radio_ai',
      feature: 'chancetek-ai-internet-radio',
      startTime,
      endTime: new Date().toISOString(),
      latencyMs: Date.now() - startedMs,
      input: {
        segmentType,
        voice,
        speed,
        isAdminPreview,
        stationId: body.stationId || 'all-eras',
        llmModel: llmModelUsed || AI_CONFIG.defaultModel,
      },
      output: {
        script: finalScript,
        hasAudio: Boolean(audioUrl),
        modelUsed,
        llmModelUsed,
        fromCache: Boolean(fromCache),
        ttsError: ttsError || null,
      },
      tags: ['ai-radio', 'chancellor', segmentType, voice],
    });

    return NextResponse.json(
      {
        ok: true,
        script: finalScript,
        audioUrl,
        voice,
        speed,
        modelUsed,
        llmModelUsed: llmModelUsed || AI_CONFIG.defaultModel,
        fromCache: Boolean(fromCache),
        ttsEnabled: cfg.ttsEnabled,
        openaiConfigured: Boolean(resolvedKey.apiKey),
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
