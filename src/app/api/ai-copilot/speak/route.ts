/**
 * ChanceTEK One — AI Voice Copilot Text-to-Speech Endpoint
 * POST /api/ai-copilot/speak
 *
 * Uses OpenAI TTS (gpt-4o-mini-tts with conversational music-companion vocal direction,
 * gracefully falling back to tts-1-hd -> tts-1). Supports configurable voices, speaking pace,
 * short-term LRU caching for snappy repeated confirmations, and full Wyres/Copilot observability.
 */

import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { AI_CONFIG, createOpenAIClientWithKey } from '@/lib/openai/config';
import { getResolvedOpenAiApiKey } from '@/lib/server/aiRadioStore';
import { generateWyresId, tracedOpenAITts } from '@/lib/telemetry/wyres';
import {
  checkCopilotRateLimit,
  resolveCopilotActor,
  sanitizeNumberArg,
  sanitizeStringArg,
} from '@/lib/voiceCopilot/security';
import { estimateOpenAiCostUsd, recordCopilotTelemetry } from '@/lib/voiceCopilot/telemetryStore';
import { CopilotVoiceId } from '@/types/voiceCopilot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

const ALLOWED_VOICES = new Set<CopilotVoiceId>([
  'nova',
  'cedar',
  'alloy',
  'shimmer',
  'echo',
  'onyx',
  'fable',
  'ash',
  'ballad',
  'verse',
]);

// Legacy tts-1/tts-1-hd safe voice mapping for newer gpt-4o-mini-tts voices
const LEGACY_VOICE_FALLBACK: Record<string, string> = {
  cedar: 'onyx',
  ash: 'onyx',
  ballad: 'echo',
  verse: 'alloy',
};

const COPILOT_VOICE_INSTRUCTIONS = [
  'Speak as the ChanceTEK One AI Copilot — an intelligent, warm, modern music companion and sonic curator.',
  'Tone: natural, conversational, polished, warm, and genuinely enthusiastic about great music — never robotic, stiff, or overly theatrical.',
  'Pacing: crisp, fluid, effortless phrasing with clean pronunciation of artist names, song titles, genres, and ChanceTEK One branding.',
].join(' ');

// Lightweight LRU audio cache (instant 0ms response for common confirmations like "Skipped to the next track")
const ttsCache = new Map<string, { audio: Buffer; modelUsed: string; createdAt: number }>();
const MAX_CACHE = 45;

export async function POST(req: NextRequest) {
  const traceId = generateWyresId('vc_tts');
  const startedMs = Date.now();
  const actor = await resolveCopilotActor(req);

  try {
    // Per-user sliding window: 90 spoken responses per 30 minutes
    const limit = checkCopilotRateLimit(`tts:${actor.userId}`, 90, 30 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        { ok: false, traceId, error: 'Voice playback rate limit reached. Please try again shortly.' },
        { status: 429, headers: NO_STORE }
      );
    }

    const body = await req.json().catch(() => null);
    const rawText = sanitizeStringArg(body?.text, 700);
    if (!rawText) {
      return NextResponse.json({ ok: false, traceId, error: 'Text is required for speech synthesis.' }, { status: 400, headers: NO_STORE });
    }

    // Strip markdown artifacts so spoken audio sounds 100% natural
    const cleanSpeech = rawText
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[*_`#>]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 620);

    const requestedVoice = sanitizeStringArg(body?.voice, 24).toLowerCase() as CopilotVoiceId;
    const voice: CopilotVoiceId = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : 'nova';
    const speed = sanitizeNumberArg(body?.speed, 0.85, 1.25) ?? 1.0;

    const cacheKey = crypto
      .createHash('sha256')
      .update(`${voice}|${speed}|${cleanSpeech}`)
      .digest('hex');

    const cached = ttsCache.get(cacheKey);
    if (cached) {
      const latencyMs = Date.now() - startedMs;
      recordCopilotTelemetry({
        id: traceId,
        traceId,
        timestamp: new Date().toISOString(),
        stage: 'speak',
        status: 'success',
        userId: actor.userId,
        latencyMs,
        model: `${cached.modelUsed}:cache`,
      });
      return new NextResponse(new Uint8Array(cached.audio), {
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': cached.audio.length.toString(),
          'X-Copilot-Trace-Id': traceId,
          'X-Copilot-TTS-Model': cached.modelUsed,
          'X-Copilot-Cache': 'HIT',
          ...NO_STORE,
        },
      });
    }

    const { apiKey } = await getResolvedOpenAiApiKey();
    if (!apiKey || apiKey.startsWith('dummy') || apiKey.length < 20) {
      return NextResponse.json(
        { ok: false, traceId, error: 'OpenAI TTS is not configured on this server.' },
        { status: 503, headers: NO_STORE }
      );
    }

    const openai = createOpenAIClientWithKey(apiKey);
    const modelAttempts = [
      { model: AI_CONFIG.ttsModel || 'gpt-4o-mini-tts', voice, useInstructions: true },
      {
        model: AI_CONFIG.ttsHdFallbackModel || 'tts-1-hd',
        voice: LEGACY_VOICE_FALLBACK[voice] || voice,
        useInstructions: false,
      },
      {
        model: AI_CONFIG.ttsLegacyModel || 'tts-1',
        voice: LEGACY_VOICE_FALLBACK[voice] || voice,
        useInstructions: false,
      },
    ];

    let audioBuffer: Buffer | null = null;
    let modelUsed = modelAttempts[0].model;
    let lastError: any = null;

    for (const attempt of modelAttempts) {
      try {
        const ttsPayload: any = {
          model: attempt.model,
          voice: attempt.voice,
          input: cleanSpeech,
          speed,
          response_format: 'mp3',
        };
        if (attempt.useInstructions) {
          ttsPayload.instructions = COPILOT_VOICE_INSTRUCTIONS;
        }
        audioBuffer = await tracedOpenAITts(openai, ttsPayload, {
          name: 'voice-copilot:tts',
          feature: 'voice-copilot',
          traceId,
          userId: actor.userId,
          tags: ['voice-copilot', 'tts', attempt.model],
        });
        modelUsed = attempt.model;
        break;
      } catch (err: any) {
        lastError = err;
        console.warn(`[Voice Copilot TTS] ${attempt.model} fallback:`, err?.message || err);
      }
    }

    if (!audioBuffer) {
      throw lastError || new Error('All OpenAI TTS synthesis models failed.');
    }

    // Store in bounded LRU cache
    if (ttsCache.size >= MAX_CACHE) {
      const oldestKey = ttsCache.keys().next().value;
      if (oldestKey) ttsCache.delete(oldestKey);
    }
    ttsCache.set(cacheKey, { audio: audioBuffer, modelUsed, createdAt: Date.now() });

    const latencyMs = Date.now() - startedMs;
    recordCopilotTelemetry({
      id: traceId,
      traceId,
      timestamp: new Date().toISOString(),
      stage: 'speak',
      status: 'success',
      userId: actor.userId,
      latencyMs,
      model: modelUsed,
      estimatedCostUsd: estimateOpenAiCostUsd({ model: modelUsed, ttsChars: cleanSpeech.length }),
    });

    return new NextResponse(new Uint8Array(audioBuffer), {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': audioBuffer.length.toString(),
        'X-Copilot-Trace-Id': traceId,
        'X-Copilot-TTS-Model': modelUsed,
        'X-Copilot-Cache': 'MISS',
        ...NO_STORE,
      },
    });
  } catch (error: any) {
    const latencyMs = Date.now() - startedMs;
    console.error('[Voice Copilot TTS] Error:', error?.message || error);
    recordCopilotTelemetry({
      id: traceId,
      traceId,
      timestamp: new Date().toISOString(),
      stage: 'speak',
      status: 'error',
      userId: actor.userId,
      latencyMs,
      model: AI_CONFIG.ttsModel,
      errorCode: error?.code || 'TTS_FAILED',
    });
    return NextResponse.json(
      { ok: false, traceId, error: 'Unable to synthesize voice response right now.' },
      { status: 500, headers: NO_STORE }
    );
  }
}

