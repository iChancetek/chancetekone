import OpenAI from 'openai';

// Centralized AI Model Configuration
// Primary LLM (text/vision/scripts): gpt-6.1-terra (with gpt-5.4-mini fallback)
// Next-Gen Studio Audio Synthesis: gpt-audio-1.5 (with gpt-audio-mini -> gpt-4o-mini-tts -> tts-1-hd -> tts-1 fallback)
// Speech-to-Text: OpenAI Whisper (whisper-1)
export const AI_CONFIG = {
  defaultModel: process.env.OPENAI_MODEL || 'gpt-6.1-terra',
  fallbackModel: 'gpt-5.4-mini',
  whisperModel: 'whisper-1',
  studioAudioModel: process.env.OPENAI_TTS_MODEL || 'gpt-audio-1.5',
  studioAudioFallbackModel: 'gpt-audio-mini',
  ttsModel: 'gpt-4o-mini-tts',
  ttsHdFallbackModel: 'tts-1-hd',
  ttsLegacyModel: 'tts-1',
  ttsVoice: 'cedar' as const, // 'cedar' | 'onyx' | 'ash' | 'ballad' | 'verse' | 'echo' | 'nova' | 'alloy' | 'fable' | 'shimmer'
  temperature: 1.0,
  maxTokens: 2048,
};

// Singleton Server-side OpenAI Client instance (for env-var key)
let openaiClientInstance: OpenAI | null = null;
let cachedEnvKey = '';

export function createOpenAIClientWithKey(rawKey: string): OpenAI {
  const apiKey = (rawKey || '').replace(/^["']|["']$/g, '').trim();
  return new OpenAI({
    apiKey: apiKey || 'dummy-key-for-build',
  });
}

export const getOpenAIClient = (): OpenAI => {
  const apiKey = (process.env.OPENAI_API_KEY || '').replace(/^["']|["']$/g, '').trim();
  if (!openaiClientInstance || apiKey !== cachedEnvKey) {
    if (!apiKey) {
      console.warn('Warning: OPENAI_API_KEY is not set in environment variables.');
    }
    cachedEnvKey = apiKey;
    openaiClientInstance = new OpenAI({
      apiKey: apiKey || 'dummy-key-for-build',
    });
  }
  return openaiClientInstance;
};
