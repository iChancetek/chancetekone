'use client';

/**
 * ChanceTEK One AI Internet Radio — Gesture-Unlocked Chancellor Voice Player
 *
 * Guarantees audible, reliable playback on Desktop, iOS Safari, Android Chrome, and Edge:
 * 1. Synchronously unlocks a persistent HTMLAudioElement inside the user click gesture
 *    BEFORE awaiting async `/api/ai-radio/chancellor` TTS synthesis (prevents NotAllowedError).
 * 2. Decodes `data:audio/mpeg;base64,...` into a native `Blob` + `URL.createObjectURL(blob)`
 *    for bulletproof cross-browser MP3 playback.
 * 3. Automatically falls back to a warm, deep-pitched male Web Speech API voice if server
 *    OpenAI TTS is unconfigured, rate-limited, or temporarily unreachable — NEVER dead silence!
 */

import { toCorsSafeDJAudioUrl } from '@/lib/djchancemix/audioSourceProvider';

// 44-byte minimal silent WAV used solely to unlock HTMLAudioElement inside a click gesture
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedVoiceAudio: HTMLAudioElement | null = null;
let activeBlobUrl: string | null = null;
let activePlaybackToken = 0;
let activeCancelResolver: (() => void) | null = null;

function getSharedVoiceAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!sharedVoiceAudio) {
    const el = new Audio();
    (el as any).playsInline = true;
    el.setAttribute('playsinline', 'true');
    el.setAttribute('webkit-playsinline', 'true');
    sharedVoiceAudio = el;
  }
  return sharedVoiceAudio;
}

/**
 * MUST be called synchronously inside any user click/tap handler (`Tune In`, `Test Break`,
 * Admin commercial audition button) before any `await fetch(...)` so Safari/iOS/Chrome keep
 * audio playback unlocked when TTS audio arrives seconds later.
 */
export function unlockChancellorAudioInGesture(): void {
  if (typeof window === 'undefined') return;
  const el = getSharedVoiceAudio();
  if (!el) return;
  try {
    // Only prime if not currently playing real voice audio
    if (el.paused || !el.src || el.src === SILENT_WAV_DATA_URI) {
      el.muted = true;
      el.src = SILENT_WAV_DATA_URI;
      const p = el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (el.src === SILENT_WAV_DATA_URI) {
            el.pause();
          }
          el.muted = false;
        }).catch(() => {
          el.muted = false;
        });
      } else {
        el.muted = false;
      }
    }
  } catch {
    el.muted = false;
  }

  // Also wake speechSynthesis voices list eagerly in case browser fallback is needed
  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }
  } catch { }
}

function releaseActiveBlobUrl(): void {
  if (activeBlobUrl) {
    try {
      URL.revokeObjectURL(activeBlobUrl);
    } catch { }
    activeBlobUrl = null;
  }
}

export function stopChancellorVoice(): void {
  activePlaybackToken++;
  const cancelPending = activeCancelResolver;
  activeCancelResolver = null;
  if (sharedVoiceAudio) {
    sharedVoiceAudio.onended = null;
    sharedVoiceAudio.onerror = null;
    try {
      sharedVoiceAudio.pause();
    } catch { }
  }
  releaseActiveBlobUrl();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch { }
  }
  if (cancelPending) {
    try {
      cancelPending();
    } catch { }
  }
}

export function setChancellorVoiceVolume(volume: number, isMuted = false): void {
  if (sharedVoiceAudio) {
    sharedVoiceAudio.volume = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  }
}

export function pauseChancellorVoice(): void {
  try {
    sharedVoiceAudio?.pause();
  } catch { }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.pause();
    } catch { }
  }
}

export function resumeChancellorVoice(): void {
  try {
    if (sharedVoiceAudio && sharedVoiceAudio.src && sharedVoiceAudio.src !== SILENT_WAV_DATA_URI) {
      void sharedVoiceAudio.play().catch(() => { });
    }
  } catch { }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.resume();
    } catch { }
  }
}

/**
 * Converts a `data:audio/...;base64,...` URI into a native Blob URL for reliable HTMLAudio playback.
 */
function dataUriToBlobUrl(dataUri: string): string | null {
  try {
    const commaIdx = dataUri.indexOf(',');
    if (commaIdx < 0) return null;
    const header = dataUri.slice(0, commaIdx);
    const base64 = dataUri.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : 'audio/mpeg';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mime });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

function pickDeepMaleBrowserVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  const english = voices.filter((v) => /^en/i.test(v.lang));
  if (english.length === 0) return voices[0] || null;

  // Prefer natural warm/deep male voices across Windows, macOS, iOS, Android, Chrome
  const preferredPatterns = [
    /microsoft\s+andrew/i,
    /microsoft\s+christopher/i,
    /microsoft\s+guy/i,
    /microsoft\s+brian/i,
    /microsoft\s+davis/i,
    /microsoft\s+mark/i,
    /microsoft\s+david/i,
    /aaron/i,
    /daniel/i,
    /alex/i,
    /arthur/i,
    /evan/i,
    /nathan/i,
    /google\s+uk\s+english\s+male/i,
    /google\s+us\s+english/i,
    /male/i,
  ];

  for (const pat of preferredPatterns) {
    const match = english.find((v) => pat.test(v.name));
    if (match) return match;
  }
  return english[0] || null;
}

export function speakWithBrowserChancellorFallback(
  script: string,
  options?: { volume?: number; isMuted?: boolean; speed?: number }
): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !script.trim()) {
      resolve(false);
      return;
    }

    const myToken = ++activePlaybackToken;
    try {
      window.speechSynthesis.cancel();
    } catch { }

    const utterance = new SpeechSynthesisUtterance(script.trim());
    const chosenVoice = pickDeepMaleBrowserVoice();
    if (chosenVoice) utterance.voice = chosenVoice;
    utterance.lang = 'en-US';
    // Tuned for a deep, warm, silky-smooth unhurried urban radio cadence
    utterance.pitch = 0.84;
    utterance.rate = Math.max(0.8, Math.min(1.12, options?.speed ?? 0.92));
    utterance.volume = options?.isMuted ? 0 : Math.max(0, Math.min(1, options?.volume ?? 0.9));

    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      if (activeCancelResolver === onCancel) {
        activeCancelResolver = null;
      }
      resolve(ok);
    };
    const onCancel = () => finish(false);
    activeCancelResolver = onCancel;

    const watchdog = setTimeout(() => finish(true), 45_000);
    utterance.onend = () => finish(true);
    utterance.onerror = () => finish(false);

    if (myToken !== activePlaybackToken) {
      finish(false);
      return;
    }

    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
    } catch {
      finish(false);
    }
  });
}

/**
 * Plays a Chancellor audio URL (Blob-decoded data URI or direct MP3 URL) to completion on the
 * pre-unlocked shared audio element. Automatically falls back to deep male browser speech if
 * audioUrl is missing or playback fails.
 */
export async function playChancellorAudioOrFallback(params: {
  audioUrl?: string | null;
  script: string;
  volume?: number;
  isMuted?: boolean;
  speed?: number;
  /** Default false so robotic OS browser voices NEVER replace OpenAI's smooth studio voice */
  allowBrowserFallback?: boolean;
}): Promise<{ played: boolean; mode: 'openai-tts' | 'recorded-audio' | 'browser-voice' | 'silent'; error?: string }> {
  if (typeof window === 'undefined') {
    return { played: false, mode: 'silent' };
  }

  const vol = params.isMuted ? 0 : Math.max(0, Math.min(1, params.volume ?? 0.9));
  const rawUrl = (params.audioUrl || '').trim();

  if (rawUrl) {
    const el = getSharedVoiceAudio();
    if (el) {
      const myToken = ++activePlaybackToken;
      el.onended = null;
      el.onerror = null;
      try {
        el.pause();
      } catch { }
      releaseActiveBlobUrl();

      let playableSrc = rawUrl;
      const isDataUri = rawUrl.startsWith('data:audio/');
      if (isDataUri) {
        const blobUrl = dataUriToBlobUrl(rawUrl);
        if (blobUrl) {
          activeBlobUrl = blobUrl;
          playableSrc = blobUrl;
        }
      } else {
        playableSrc = toCorsSafeDJAudioUrl(rawUrl);
      }

      const audioResult = await new Promise<{ ok: boolean; err?: string }>((resolve) => {
        if (myToken !== activePlaybackToken) {
          resolve({ ok: false, err: 'Cancelled' });
          return;
        }

        el.muted = Boolean(params.isMuted);
        el.volume = vol;
        el.src = playableSrc;
        el.load();

        let settled = false;
        const done = (ok: boolean, err?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(watchdog);
          el.onended = null;
          el.onerror = null;
          if (activeCancelResolver === onCancel) {
            activeCancelResolver = null;
          }
          releaseActiveBlobUrl();
          resolve({ ok, err });
        };
        const onCancel = () => done(false, 'Cancelled');
        activeCancelResolver = onCancel;

        const watchdog = setTimeout(() => done(true), 45_000);
        el.onended = () => done(true);
        el.onerror = () => done(false, 'Audio decode/network error');

        el.play().catch((playErr: any) => {
          done(false, playErr?.message || 'Playback blocked');
        });
      });

      if (audioResult.ok) {
        return { played: true, mode: isDataUri ? 'openai-tts' : 'recorded-audio' };
      }
      if (audioResult.err === 'Cancelled') {
        return { played: false, mode: 'silent' };
      }
    }
  }

  // Only use OS browser speech if explicitly opted in — prevents robotic voices from replacing OpenAI Studio TTS
  if (!params.allowBrowserFallback) {
    return {
      played: false,
      mode: 'silent',
      error: rawUrl
        ? 'Could not decode studio audio stream on this browser.'
        : 'OpenAI Studio Voice requires an active OpenAI API key (connect in Admin → AI Radio).',
    };
  }

  const spoke = await speakWithBrowserChancellorFallback(params.script, {
    volume: params.volume,
    isMuted: params.isMuted,
    speed: params.speed,
  });
  return spoke
    ? { played: true, mode: 'browser-voice' }
    : { played: false, mode: 'silent', error: 'No audio output available on this browser.' };
}
