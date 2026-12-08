/**
 * ChanceTEK One — AI Voice Copilot Speech-to-Text Endpoint
 * POST /api/ai-copilot/transcribe
 *
 * Uses OpenAI Whisper (whisper-1) with music/catalog contextual prompting
 * to maximize accuracy on song titles, artist names, genres, and conversational requests.
 * Processes microphone audio strictly in memory — never retains raw audio recordings.
 */

import { NextRequest, NextResponse } from 'next/server';
import { AI_CONFIG, createOpenAIClientWithKey } from '@/lib/openai/config';
import { getResolvedOpenAiApiKey } from '@/lib/server/aiRadioStore';
import { generateWyresId, tracedOpenAIWhisper } from '@/lib/telemetry/wyres';
import { checkCopilotRateLimit, resolveCopilotActor, sanitizeStringArg } from '@/lib/voiceCopilot/security';
import { estimateOpenAiCostUsd, recordCopilotTelemetry } from '@/lib/voiceCopilot/telemetryStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB safety ceiling
const NO_STORE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

function resolveExtensionFromMime(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'webm';
}

export async function POST(req: NextRequest) {
  const traceId = generateWyresId('vc_stt');
  const startedMs = Date.now();
  const actor = await resolveCopilotActor(req);

  try {
    // Sliding-window rate limit: 60 voice transcriptions per actor per 10 minutes
    const limit = checkCopilotRateLimit(`stt:${actor.userId}`, 60, 10 * 60 * 1000);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          traceId,
          error: `Voice transcription rate limit reached. Please wait ${limit.retryAfterSeconds}s.`,
        },
        { status: 429, headers: NO_STORE }
      );
    }

    const formData = await req.formData();
    const file = formData.get('file') as Blob | null;
    const requestedLanguage = sanitizeStringArg(formData.get('language'), 12) || undefined;
    const contextHint = sanitizeStringArg(formData.get('contextPrompt'), 240);
    const durationSec = Math.max(0.5, Math.min(180, Number(formData.get('durationSec') || 4)));

    if (!file || file.size === 0) {
      return NextResponse.json(
        { ok: false, traceId, error: 'No audio recording was captured. Please tap the mic and speak clearly.' },
        { status: 400, headers: NO_STORE }
      );
    }

    if (file.size < 400) {
      return NextResponse.json(
        { ok: false, traceId, error: 'The recording was too short or silent. Please hold and speak your music request.' },
        { status: 400, headers: NO_STORE }
      );
    }

    if (file.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { ok: false, traceId, error: 'Audio recording exceeds the maximum allowed size (12 MB).' },
        { status: 413, headers: NO_STORE }
      );
    }

    const { apiKey } = await getResolvedOpenAiApiKey();
    if (!apiKey || apiKey.startsWith('dummy') || apiKey.length < 20) {
      const latencyMs = Date.now() - startedMs;
      recordCopilotTelemetry({
        id: traceId,
        traceId,
        timestamp: new Date().toISOString(),
        stage: 'transcribe',
        status: 'error',
        userId: actor.userId,
        latencyMs,
        model: AI_CONFIG.whisperModel,
        errorCode: 'OPENAI_KEY_MISSING',
      });
      return NextResponse.json(
        {
          ok: false,
          traceId,
          error: 'OpenAI Whisper is not connected yet. Configure your OpenAI API key in Admin or server environment.',
        },
        { status: 503, headers: NO_STORE }
      );
    }

    const openai = createOpenAIClientWithKey(apiKey);
    const mimeType = file.type || 'audio/webm';
    const ext = resolveExtensionFromMime(mimeType);
    const audioFile = new File([file], `voice-copilot.${ext}`, { type: mimeType });

    // Contextual Whisper prompt boosts accuracy on platform branding, music genres, and artist names
    const musicPrompt = [
      'ChanceTEK One AI Music Copilot. Genres: Neo Soul, R&B, Hip-Hop, Boom Bap, Breakbeat, Smooth Jazz, Funk, Soul, House, Afrobeats.',
      'Common artists: Michael Jackson, Janet Jackson, Luther Vandross, Lauryn Hill, Erykah Badu, D’Angelo, Aaliyah, Carl Thomas, Tevin Campbell, Avant, 112, Ashanti, Chris Brown, SWV, Blackstreet, Brownstone, DJ Chancellor.',
      contextHint ? `Session context: ${contextHint}` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 600);

    const transcription = await tracedOpenAIWhisper(
      openai,
      {
        file: audioFile,
        model: AI_CONFIG.whisperModel,
        prompt: musicPrompt,
        ...(requestedLanguage ? { language: requestedLanguage } : {}),
      },
      {
        name: 'voice-copilot:stt-whisper',
        feature: 'voice-copilot',
        traceId,
        userId: actor.userId,
        tags: ['voice-copilot', 'stt', 'whisper'],
      }
    );

    const text = (transcription.text || '').trim();
    const latencyMs = Date.now() - startedMs;

    // Filter classic Whisper silence hallucinations ("Thank you.", "MBC", "Subtitles by...")
    const isLikelySilenceHallucination =
      !text ||
      (durationSec < 1.5 &&
        /^(thank you\.?|thanks for watching\.?|you|bye\.?|\.+|subtitles by.*)$/i.test(text));

    recordCopilotTelemetry({
      id: traceId,
      traceId,
      timestamp: new Date().toISOString(),
      stage: 'transcribe',
      status: isLikelySilenceHallucination ? 'error' : 'success',
      userId: actor.userId,
      latencyMs,
      model: AI_CONFIG.whisperModel,
      estimatedCostUsd: estimateOpenAiCostUsd({ model: AI_CONFIG.whisperModel, audioSeconds: durationSec }),
      errorCode: isLikelySilenceHallucination ? 'UNCLEAR_AUDIO' : undefined,
    });

    if (isLikelySilenceHallucination) {
      return NextResponse.json(
        {
          ok: false,
          traceId,
          unclearAudio: true,
          error: "I couldn't quite catch that. Try speaking a bit closer to your mic or tap a suggestion.",
          latencyMs,
        },
        { status: 200, headers: NO_STORE }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        traceId,
        text,
        model: AI_CONFIG.whisperModel,
        latencyMs,
      },
      { headers: NO_STORE }
    );
  } catch (error: any) {
    const latencyMs = Date.now() - startedMs;
    console.error('[Voice Copilot STT] Error:', error?.message || error);
    recordCopilotTelemetry({
      id: traceId,
      traceId,
      timestamp: new Date().toISOString(),
      stage: 'transcribe',
      status: 'error',
      userId: actor.userId,
      latencyMs,
      model: AI_CONFIG.whisperModel,
      errorCode: error?.code || 'STT_FAILED',
    });
    return NextResponse.json(
      {
        ok: false,
        traceId,
        error: 'Voice transcription encountered a temporary issue. Please try speaking again or type your request.',
        latencyMs,
      },
      { status: 500, headers: NO_STORE }
    );
  }
}

