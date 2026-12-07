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

// Desktop-only Pro FM Broadcast Voice Mastering Bus (+6.8 dB makeup gain + vocal clarity EQ + soft limiter)
// Never enabled on iOS/Android mobile PWAs so native OS background playback is never interrupted!
let voiceAudioCtx: AudioContext | null = null;
let voiceSourceNode: MediaElementAudioSourceNode | null = null;
let voiceGainNode: GainNode | null = null;
let voiceWebAudioActive = false;

function isMobileOrPwaVoiceEnv(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return true;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const isAndroid = /Android/i.test(ua);
  const isStandalonePwa =
    Boolean((navigator as any).standalone) ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);
  return isIOS || isAndroid || isStandalonePwa;
}

function ensureDesktopVoiceMasteringBus(el: HTMLAudioElement, volume: number, isMuted: boolean): void {
  if (typeof window === 'undefined' || isMobileOrPwaVoiceEnv()) return;
  try {
    if (!voiceAudioCtx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      voiceAudioCtx = new AudioCtx({ latencyHint: 'interactive' });

      const highpass = voiceAudioCtx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 75;

      // Subtle warm FM studio vocal presence boost so Chancellor cuts cleanly over music beds
      const presence = voiceAudioCtx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 2650;
      presence.Q.value = 1.0;
      presence.gain.value = 3.0;

      voiceGainNode = voiceAudioCtx.createGain();

      // Smooth broadcast leveling compressor prevents clipping while keeping Chancellor loud & rich
      const compressor = voiceAudioCtx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 10;
      compressor.ratio.value = 4.5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.12;

      voiceSourceNode = voiceAudioCtx.createMediaElementSource(el);
      voiceSourceNode.connect(highpass);
      highpass.connect(presence);
      presence.connect(voiceGainNode);
      voiceGainNode.connect(compressor);
      compressor.connect(voiceAudioCtx.destination);
      voiceWebAudioActive = true;
    }

    if (voiceAudioCtx.state === 'suspended') {
      void voiceAudioCtx.resume().catch(() => {});
    }

    if (voiceGainNode && voiceAudioCtx) {
      // +6.8 dB broadcast makeup gain (2.2x) compensates for OpenAI TTS (-20 LUFS) vs mastered R&B (-9 LUFS)
      const targetGain = isMuted ? 0 : Math.min(2.4, Math.max(0.25, volume) * 2.2);
      voiceGainNode.gain.setTargetAtTime(targetGain, voiceAudioCtx.currentTime, 0.025);
    }
    el.volume = 1;
  } catch {
    voiceWebAudioActive = false;
  }
}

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
    el.crossOrigin = 'anonymous';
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
  try {
    const navAny = navigator as any;
    if (navAny?.audioSession && navAny.audioSession.type !== 'playback') {
      navAny.audioSession.type = 'playback';
    }
  } catch { }
  const el = getSharedVoiceAudio();
  if (!el) return;
  if (!isMobileOrPwaVoiceEnv()) {
    ensureDesktopVoiceMasteringBus(el, 0.9, false);
  }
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
  if (voiceWebAudioActive && voiceGainNode && voiceAudioCtx) {
    const targetGain = isMuted ? 0 : Math.min(2.4, Math.max(0.25, volume) * 2.2);
    voiceGainNode.gain.setTargetAtTime(targetGain, voiceAudioCtx.currentTime, 0.03);
    if (sharedVoiceAudio) sharedVoiceAudio.volume = 1;
    return;
  }
  if (sharedVoiceAudio) {
    // Full broadcast vocal headroom on mobile native audio mode
    const mobileVol = isMuted ? 0 : Math.min(1, Math.max(volume * 1.25, volume > 0 ? 1.0 : 0));
    sharedVoiceAudio.volume = mobileVol;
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

function encodeMonoWavBlob(samples: Float32Array, sampleRate: number): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-0.96, Math.min(0.96, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Offline FM broadcast vocal mastering for Mobile/iOS native <audio> playback:
 * Boosts OpenAI TTS (-20 LUFS) by +8.3 dB with a +3.5 dB @ 2.65 kHz presence lift and soft
 * brickwall leveling compressor inside OfflineAudioContext (~25ms, NEVER touches live AudioContext
 * so iOS/Android background screen-switching remains 100% bulletproof!).
 */
async function buildBroadcastBoostedMobileBlobUrl(rawSrc: string): Promise<string | null> {
  if (typeof window === 'undefined' || !isMobileOrPwaVoiceEnv()) return null;
  const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  if (!OfflineCtx) return null;

  try {
    let arrayBuf: ArrayBuffer;
    if (rawSrc.startsWith('data:audio/')) {
      const commaIdx = rawSrc.indexOf(',');
      if (commaIdx < 0) return null;
      const binary = atob(rawSrc.slice(commaIdx + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      arrayBuf = bytes.buffer;
    } else if (rawSrc.startsWith('blob:')) {
      const res = await fetch(rawSrc);
      arrayBuf = await res.arrayBuffer();
    } else {
      return null;
    }

    const decodeCtx = new OfflineCtx(1, 1, 24000);
    const decoded: AudioBuffer = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
    if (!decoded || decoded.length < 100) return null;

    const renderCtx = new OfflineCtx(1, decoded.length, decoded.sampleRate);
    const src = renderCtx.createBufferSource();
    src.buffer = decoded;

    const highpass = renderCtx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 80;

    const presence = renderCtx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2650;
    presence.Q.value = 1.0;
    presence.gain.value = 3.5;

    const boost = renderCtx.createGain();
    boost.gain.value = 2.6;

    const limiter = renderCtx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;

    src.connect(highpass);
    highpass.connect(presence);
    presence.connect(boost);
    boost.connect(limiter);
    limiter.connect(renderCtx.destination);
    src.start(0);

    const rendered: AudioBuffer = await renderCtx.startRendering();
    const channelData = rendered.getChannelData(0);
    const wavBlob = encodeMonoWavBlob(channelData, rendered.sampleRate);
    return URL.createObjectURL(wavBlob);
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

  // Keep Chancellor loud & clear against mastered R&B tracks on all platforms
  const baseVol = Math.max(0, Math.min(1, params.volume ?? 0.9));
  const vol = params.isMuted ? 0 : Math.min(1, Math.max(baseVol * 1.25, baseVol > 0 ? 1.0 : 0));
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

      if (el === sharedVoiceAudio && !isMobileOrPwaVoiceEnv()) {
        ensureDesktopVoiceMasteringBus(el, baseVol, Boolean(params.isMuted));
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
      el.volume = voiceWebAudioActive && el === sharedVoiceAudio ? 1 : vol;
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

      // On mobile/iOS native audio mode, apply fast offline FM broadcast loudness mastering (+8.3 dB)
      // so Chancellor cuts boldly and clearly right over the beginning of playing songs!
      if ((isDataUri || isPredecodedBlob) && isMobileOrPwaVoiceEnv()) {
        const boostedUrl = await Promise.race([
          buildBroadcastBoostedMobileBlobUrl(rawUrl),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (boostedUrl) {
          activeBlobUrl = boostedUrl;
          playableSrc = boostedUrl;
        }
      }

      if (playableSrc === rawUrl) {
        if (isDataUri) {
          const blobUrl = dataUriToBlobUrl(rawUrl);
          if (blobUrl) {
            activeBlobUrl = blobUrl;
            playableSrc = blobUrl;
          }
        } else if (!isPredecodedBlob) {
          playableSrc = toCorsSafeDJAudioUrl(rawUrl);
        }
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
