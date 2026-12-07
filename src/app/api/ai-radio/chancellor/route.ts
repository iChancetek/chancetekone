import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getOpenAIClient, AI_CONFIG } from '@/lib/openai/config';
import { getServerAiRadioConfig } from '@/lib/server/aiRadioStore';
import {
  OFFICIAL_RADIO_IDENTITY,
  VerifiedEntertainmentHeadline,
  VerifiedWeatherReport,
} from '@/types/aiRadio';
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
  'Never sound robotic, rushed, overly excited, or overly theatrical. Keep phrasing smooth, effortless, and authentic.',
].join(' ');

// In-memory TTS audio cache (saves latency & API cost for recurring station IDs)
const ttsAudioCache = new Map<string, { audioUrl: string; createdAt: number }>();
const MAX_AUDIO_CACHE_ITEMS = 45;

// Soft hourly protection ceiling (generous enough for continuous radio breaks + intros)
const MAX_CHANCELLOR_TTS_PER_HOUR = 60;
const rateState = { count: 0, windowStart: Date.now() };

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

function buildChancellorScript(params: {
  segmentType: 'station-welcome' | 'song-intro' | 'commercial-break' | 'preview-voice';
  customScript?: string;
  commercialScript?: string;
  commercialIntroOnly?: boolean;
  upcomingTrack?: { title: string; artistName: string; albumTitle?: string; genre?: string };
  previousTrack?: { title: string; artistName: string };
  weather?: VerifiedWeatherReport | null;
  entertainment?: VerifiedEntertainmentHeadline | null;
}): string {
  if (params.customScript && params.customScript.trim()) {
    return params.customScript.trim();
  }

  if (params.segmentType === 'station-welcome') {
    const first = params.upcomingTrack;
    const songLine = first
      ? ` Let's ease into the vibe with "${first.title}" by ${first.artistName}.`
      : '';
    return `${OFFICIAL_RADIO_IDENTITY.primaryBranding} Where Neo Soul meets the algorithm.${songLine}`;
  }

  if (params.segmentType === 'song-intro') {
    const next = params.upcomingTrack;
    const prev = params.previousTrack;
    if (!next) {
      return `You're locked in to ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}. I'm Chancellor, keeping the Neo Soul and R&B flowing.`;
    }
    if (prev && prev.title !== next.title) {
      return `That was "${prev.title}" from ${prev.artistName}. Keeping the groove smooth on ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}, here's ${next.artistName} with "${next.title}".`;
    }
    return `You're tuned in to ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}. I'm Chancellor — up next, ${next.artistName} with "${next.title}".`;
  }

  if (params.segmentType === 'commercial-break') {
    const segments: string[] = [];

    if (params.commercialIntroOnly) {
      segments.push(
        `We'll be right back with more Neo Soul and R&B on ${OFFICIAL_RADIO_IDENTITY.stationNameTitle}. Stay locked in with Chancellor.`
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
        `Now let's get right back to the music — here's ${params.upcomingTrack.artistName} with "${params.upcomingTrack.title}".`
      );
    }

    return segments.join(' ');
  }

  return OFFICIAL_RADIO_IDENTITY.primaryBranding;
}

async function synthesizeChancellorVoice(
  script: string,
  voice: 'onyx' | 'ash' | 'echo',
  speed: number,
  traceId: string,
  parentRunId: string
): Promise<{ audioUrl: string | null; modelUsed: string }> {
  const cleanInput = script.trim().slice(0, 720);
  if (!cleanInput) return { audioUrl: null, modelUsed: 'none' };

  const cacheKey = crypto
    .createHash('sha1')
    .update(`${voice}|${speed}|${cleanInput}`)
    .digest('hex');

  const cached = ttsAudioCache.get(cacheKey);
  if (cached) {
    return { audioUrl: cached.audioUrl, modelUsed: 'cache' };
  }

  if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'dummy-key-for-build') {
    return { audioUrl: null, modelUsed: 'unconfigured' };
  }

  if (!allowTtsRequest()) {
    return { audioUrl: null, modelUsed: 'rate-limited' };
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
      return { audioUrl, modelUsed: attempt.model };
    } catch (err: any) {
      console.warn(`[Chancellor TTS] Model ${attempt.model} fallback:`, err?.message || err);
    }
  }

  return { audioUrl: null, modelUsed: 'fallback-text' };
}

/**
 * POST /api/ai-radio/chancellor
 * Synthesizes Chancellor's signature broadcast segments (Welcome, Song Intro, Commercial Break
 * with optional verified Weather & Entertainment updates, or Admin Voice Audition).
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
    const segmentType = body.segmentType || 'station-welcome';

    const script = buildChancellorScript({
      segmentType,
      customScript: typeof body.script === 'string' ? body.script : undefined,
      commercialScript: typeof body.commercialScript === 'string' ? body.commercialScript : undefined,
      commercialIntroOnly: Boolean(body.commercialIntroOnly),
      upcomingTrack: body.upcomingTrack,
      previousTrack: body.previousTrack,
      weather: body.weather || null,
      entertainment: body.entertainment || null,
    });

    const voice = cfg.chancellorVoice || 'onyx';
    const speed = cfg.chancellorVoiceSpeed || 0.94;

    const { audioUrl, modelUsed } = await synthesizeChancellorVoice(
      script,
      voice,
      speed,
      runId,
      runId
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
      input: { segmentType, voice, speed },
      output: { script, hasAudio: Boolean(audioUrl), modelUsed },
      tags: ['ai-radio', 'chancellor', segmentType],
    });

    return NextResponse.json(
      {
        ok: true,
        script,
        audioUrl,
        voice,
        modelUsed,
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

