'use client';

/**
 * ChanceTEK One AI Internet Radio — Gesture-Unlocked Chancellor Voice Player
 *
 * Guarantees audible, zero-gap, background-resilient playback on Desktop, iOS Safari/PWA,
 * Android Chrome/PWA, and Edge:
 * 1. Synchronously unlocks a persistent HTMLAudioElement inside the user tap/click gesture
 *    so iOS Safari & Android Chrome keep voice playback unlocked across screen switches.
 * 2. Supports pre-decoding `data:audio/mpeg;base64,...` into a ready `Blob` URL ahead of time
 *    so commercials start at 0ms latency immediately after Song 3 ends (zero quiet gap!).
 * 3. Fires `onNearEnd` (~1.2s before end) so Song 4 can blend smoothly under Chancellor's
 *    closing breath — never a pause or quiet moment.
 * 4. Keeps voice playback alive if iOS/Android fires a transient background `pause` event.
 */

import { toCorsSafeDJAudioUrl } from '@/lib/djchancemix/audioSourceProvider';

// 44-byte minimal silent WAV used solely to unlock HTMLAudioElement inside a click/tap gesture
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedVoiceAudio: HTMLAudioElement | null = null;
let activeBlobUrl: string | null = null;
let activePlaybackToken = 0;
let activeCancelResolver: (() => void) | null = null;
let voicePlayingActive = false;
let voiceUserPaused = false;

function ensureAudioDomHost(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  let host = document.getElementById('chancetek-ai-radio-audio-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'chancetek-ai-radio-audio-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'position:fixed;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;z-index:-1;';
    document.body.appendChild(host);
  }
  return host;
}

function getSharedVoiceAudio(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!sharedVoiceAudio) {
    const el = document.createElement('audio');
    el.preload = 'auto';
    (el as any).playsInline = true;
    el.setAttribute('playsinline', 'true');
    el.setAttribute('webkit-playsinline', 'true');
    el.setAttribute('x-webkit-airplay', 'allow');
    ensureAudioDomHost()?.appendChild(el);
    // Screen-switch / lock continuity guard for active commercial or DJ voice playback
    el.addEventListener('pause', () => {
      if (
        voicePlayingActive &&
        !voiceUserPaused &&
        !el.ended &&
        el.src &&
        el.src !== SILENT_WAV_DATA_URI &&
        typeof document !== 'undefined' &&
        document.hidden
      ) {
        void el.play().catch(() => {});
      }
    });
    sharedVoiceAudio = el;
  }
  return sharedVoiceAudio;
}

/**
 * MUST be called synchronously inside any user click/tap handler (`Power ON`, `Test Break`,
 * Admin audition button) before any `await fetch(...)` so Safari/iOS/Android keep
 * audio playback unlocked even when switching apps or locking the screen.
 */
export function unlockChancellorAudioInGesture(): void {
  if (typeof window === 'undefined') return;
  const el = getSharedVoiceAudio();
  if (!el) return;
  try {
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

  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }
  } catch { }
}

/**
 * Called by visibilitychange / pageshow / pagehide background continuity guard.
 */
export function keepChancellorVoiceAliveInBackground(): void {
  if (!voicePlayingActive || voiceUserPaused || !sharedVoiceAudio) return;
  if (
    sharedVoiceAudio.paused &&
    !sharedVoiceAudio.ended &&
    sharedVoiceAudio.src &&
    sharedVoiceAudio.src !== SILENT_WAV_DATA_URI
  ) {
    void sharedVoiceAudio.play().catch(() => {});
  }
}

export function isChancellorVoiceActive(): boolean {
  return voicePlayingActive;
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
  voicePlayingActive = false;
  voiceUserPaused = false;
  const cancelPending = activeCancelResolver;
  activeCancelResolver = null;
  if (sharedVoiceAudio) {
    sharedVoiceAudio.onended = null;
    sharedVoiceAudio.onerror = null;
    sharedVoiceAudio.ontimeupdate = null;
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
  voiceUserPaused = true;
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
  voiceUserPaused = false;
  try {
    if (sharedVoiceAudio && sharedVoiceAudio.src && sharedVoiceAudio.src !== SILENT_WAV_DATA_URI) {
      void sharedVoiceAudio.play().catch(() => {});
    }
  } catch { }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.resume();
    } catch { }
  }
}

/**
 * Converts a `data:audio/...;base64,...` URI into a native Blob URL for zero-latency HTMLAudio playback.
 */
export function dataUriToBlobUrl(dataUri: string): string | null {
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
    utterance.pitch = 0.88;
    utterance.rate = Math.max(0.85, Math.min(1.15, options?.speed ?? 0.98));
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
 * Plays a Chancellor audio URL (Blob-decoded data URI, pre-decoded blob: URL, or direct MP3 URL)
 * to completion on the pre-unlocked shared audio element.
 * Fires `onNearEnd` when <= `nearEndLeadSec` seconds remain so music can blend seamlessly underneath!
 */
export async function playChancellorAudioOrFallback(params: {
  audioUrl?: string | null;
  script: string;
  volume?: number;
  isMuted?: boolean;
  speed?: number;
  /** Default false so robotic OS browser voices NEVER replace OpenAI's smooth studio voice */
  allowBrowserFallback?: boolean;
  /** Lead time before clip ends to notify engine for zero-gap music blend (default: 1.2s) */
  nearEndLeadSec?: number;
  onNearEnd?: () => void;
  /** Optional already-unlocked audio element (e.g. standby deck on iOS/Android background) */
  fallbackAudioElement?: HTMLAudioElement | null;
}): Promise<{ played: boolean; mode: 'openai-tts' | 'recorded-audio' | 'browser-voice' | 'silent'; error?: string }> {
  if (typeof window === 'undefined') {
    return { played: false, mode: 'silent' };
  }

  const vol = params.isMuted ? 0 : Math.max(0, Math.min(1, params.volume ?? 0.9));
  const rawUrl = (params.audioUrl || '').trim();
  const nearEndLead = params.nearEndLeadSec ?? 1.2;

  const attemptPlayOnElement = (
    el: HTMLAudioElement,
    playableSrc: string,
    myToken: number,
    fireNearEndEarly = true
  ): Promise<{ ok: boolean; err?: string }> =>
    new Promise<{ ok: boolean; err?: string }>((resolve) => {
      if (myToken !== activePlaybackToken) {
        resolve({ ok: false, err: 'Cancelled' });
        return;
      }

      el.onended = null;
      el.onerror = null;
      el.ontimeupdate = null;
      try {
        el.pause();
      } catch { }

      voicePlayingActive = true;
      voiceUserPaused = false;
      el.muted = Boolean(params.isMuted);
      el.volume = vol;
      el.src = playableSrc;
      el.load();

      let settled = false;
      let nearEndFired = false;
      let retriedPlay = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;

      const done = (ok: boolean, err?: string) => {
        if (settled) return;
        settled = true;
        voicePlayingActive = false;
        clearTimeout(watchdog);
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        el.onended = null;
        el.onerror = null;
        el.ontimeupdate = null;
        if (activeCancelResolver === onCancel) {
          activeCancelResolver = null;
        }
        resolve({ ok, err });
      };
      const onCancel = () => {
        try {
          el.pause();
        } catch { }
        done(false, 'Cancelled');
      };
      activeCancelResolver = onCancel;

      const watchdog = setTimeout(() => done(true), 60_000);
      el.ontimeupdate = () => {
        if (!fireNearEndEarly || nearEndFired || !params.onNearEnd) return;
        const dur = el.duration;
        const cur = el.currentTime || 0;
        if (Number.isFinite(dur) && dur > 2.2 && dur - cur <= nearEndLead) {
          nearEndFired = true;
          try {
            params.onNearEnd();
          } catch { }
        }
      };
      el.onended = () => {
        if (!nearEndFired && params.onNearEnd) {
          nearEndFired = true;
          try {
            params.onNearEnd();
          } catch { }
        }
        done(true);
      };
      el.onerror = () => done(false, 'Audio decode/network error');

      const tryPlay = () => {
        if (settled || myToken !== activePlaybackToken) return;
        const p = el.play();
        if (p && typeof p.catch === 'function') {
          p.catch((playErr: any) => {
            if (settled || myToken !== activePlaybackToken) return;
            const errMsg = playErr?.message || playErr?.name || 'Playback blocked';
            if (!retriedPlay && /abort|interrupt|notready|load/i.test(errMsg)) {
              retriedPlay = true;
              retryTimer = setTimeout(tryPlay, 180);
              return;
            }
            done(false, errMsg);
          });
        }
      };

      tryPlay();
    });

  if (rawUrl) {
    const primaryEl = getSharedVoiceAudio();
    if (primaryEl) {
      const myToken = ++activePlaybackToken;
      releaseActiveBlobUrl();

      let playableSrc = rawUrl;
      const isDataUri = rawUrl.startsWith('data:audio/');
      const isPredecodedBlob = rawUrl.startsWith('blob:');
      if (isDataUri) {
        const blobUrl = dataUriToBlobUrl(rawUrl);
        if (blobUrl) {
          activeBlobUrl = blobUrl;
          playableSrc = blobUrl;
        }
      } else if (!isPredecodedBlob) {
        playableSrc = toCorsSafeDJAudioUrl(rawUrl);
      }

      let audioResult = await attemptPlayOnElement(primaryEl, playableSrc, myToken);

      // Mobile PWA locked-screen rescue: if sharedVoiceAudio was idle for 12+ mins and iOS/Android
      // blocks play(), fall back immediately to an already-unlocked broadcast deck audio element!
      if (
        !audioResult.ok &&
        audioResult.err !== 'Cancelled' &&
        myToken === activePlaybackToken &&
        params.fallbackAudioElement &&
        params.fallbackAudioElement !== primaryEl
      ) {
        audioResult = await attemptPlayOnElement(params.fallbackAudioElement, playableSrc, myToken, false);
      }

      releaseActiveBlobUrl();

      if (audioResult.ok) {
        return { played: true, mode: isDataUri || isPredecodedBlob ? 'openai-tts' : 'recorded-audio' };
      }
      if (audioResult.err === 'Cancelled') {
        return { played: false, mode: 'silent' };
      }
    }
  }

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
