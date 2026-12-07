import { NextRequest, NextResponse } from 'next/server';
import { AI_CONFIG, createOpenAIClientWithKey } from '@/lib/openai/config';
import { getResolvedOpenAiApiKey } from '@/lib/server/aiRadioStore';
import { tracedOpenAIWhisper } from '@/lib/telemetry/wyres';

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as Blob | null;
    const requestedLanguage = (formData.get('language') as string) || undefined;

    if (!file) {
      return NextResponse.json({ error: 'No audio file provided' }, { status: 400 });
    }

    const { apiKey } = await getResolvedOpenAiApiKey();
    if (!apiKey) {
      return NextResponse.json(
        { error: 'OpenAI API key not configured. Connect your OpenAI API key in Admin → AI Radio to use OpenAI Whisper.' },
        { status: 503 }
      );
    }

    const openai = createOpenAIClientWithKey(apiKey);

    // Convert Blob to File object suitable for OpenAI Whisper SDK
    const audioFile = new File([file], 'audio.webm', { type: file.type || 'audio/webm' });

    const transcription = await tracedOpenAIWhisper(
      openai,
      {
        file: audioFile,
        model: AI_CONFIG.whisperModel,
        ...(requestedLanguage ? { language: requestedLanguage } : {}),
      },
      {
        name: 'voice-copilot:whisper-transcribe',
        feature: 'voice-transcription',
        tags: ['voice-copilot', 'stt', 'whisper'],
      }
    );

    return NextResponse.json({ text: transcription.text, model: AI_CONFIG.whisperModel });
  } catch (error: any) {
    console.error('Whisper transcription error:', error);
    return NextResponse.json({ error: error.message || 'Transcription failed' }, { status: 500 });
  }
}
