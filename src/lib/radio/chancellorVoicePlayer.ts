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
import { masterBroadcastFloatSamples } from '@/lib/radio/broadcastAudioMastering';

// 44-byte minimal silent WAV used solely to unlock HTMLAudioElement inside a click/tap gesture
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedVoiceAudio: HTMLAudioElement | null = null;
let activeVoiceAudioEl: HTMLAudioElement | null = null;
let activeBlobUrl: string | null = null;
let activePlaybackToken = 0;
let activeCancelResolver: (() => void) | null = null;
let voicePlayingActive = false;
let voiceUserPaused = false;
let cachedMobileKeepaliveBlobUrl: string | null = null;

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
  const isMobileUa = /Mobile|Mobi|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isCoarseMobileViewport =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.innerWidth || 9999, window.screen?.width || 9999) <= 1024;
  const isStandalonePwa =
    Boolean((navigator as any).standalone) ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches);
  return isIOS || isAndroid || isMobileUa || isCoarseMobileViewport || isStandalonePwa;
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
      highpass.frequency.value = 80;

      // Crisp FM broadcast vocal presence boost so Chancellor is unmistakable on every speaker
      const presence = voiceAudioCtx.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 2800;
      presence.Q.value = 0.9;
      presence.gain.value = 2.5;

      voiceGainNode = voiceAudioCtx.createGain();

      // Transparent ceiling brickwall safety limiter ONLY (-1.2 dB) — NEVER squashes broadcast loudness back down!
      const safetyLimiter = voiceAudioCtx.createDynamicsCompressor();
      safetyLimiter.threshold.value = -1.2;
      safetyLimiter.knee.value = 3;
      safetyLimiter.ratio.value = 16;
      safetyLimiter.attack.value = 0.002;
      safetyLimiter.release.value = 0.06;

      voiceSourceNode = voiceAudioCtx.createMediaElementSource(el);
      voiceSourceNode.connect(highpass);
      highpass.connect(presence);
      presence.connect(voiceGainNode);
      voiceGainNode.connect(safetyLimiter);
      safetyLimiter.connect(voiceAudioCtx.destination);
      voiceWebAudioActive = true;
    }

    if (voiceAudioCtx.state === 'suspended') {
      void voiceAudioCtx.resume().catch(() => {});
    }

    if (voiceGainNode && voiceAudioCtx) {
      // Generous broadcast vocal gain (+3.2 dB over user slider; server WAV is already mastered to -9 dBFS RMS!)
      const targetGain = isMuted ? 0 : Math.min(1.85, Math.max(0.45, volume) * 1.45);
      voiceGainNode.gain.setTargetAtTime(targetGain, voiceAudioCtx.currentTime, 0.02);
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
  const el = activeVoiceAudioEl || sharedVoiceAudio;
  if (!voicePlayingActive || voiceUserPaused || !el) return;
  if (
    el.paused &&
    !el.ended &&
    el.src &&
    el.src !== SILENT_WAV_DATA_URI
  ) {
    void el.play().catch(() => {});
  }
}

export function isChancellorVoiceActive(): boolean {
  return voicePlayingActive;
}

export function isChancellorVoiceUserPaused(): boolean {
  return voiceUserPaused;
}

/**
 * Generates and caches a 2-second valid PCM silent WAV Blob URL (32 KB in RAM).
 * Used ONLY on mobile devices during rare unavoidable background fetches so Deck A
 * stays actively playing (looping silent PCM) and iOS Safari / Android Chrome NEVER
 * suspend the background tab or release the OS MediaSession before the announcement starts.
 */
export function getMobileSilentKeepaliveBlobUrl(): string {
  if (cachedMobileKeepaliveBlobUrl) return cachedMobileKeepaliveBlobUrl;
  if (typeof window === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return SILENT_WAV_DATA_URI;
  }
  try {
    const samples = new Float32Array(16000); // 2.0 seconds @ 8kHz mono PCM
    const blob = encodeMonoWavBlob(samples, 8000);
    cachedMobileKeepaliveBlobUrl = URL.createObjectURL(blob);
    return cachedMobileKeepaliveBlobUrl;
  } catch {
    return SILENT_WAV_DATA_URI;
  }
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
  const targetEls = new Set<HTMLAudioElement>();
  if (sharedVoiceAudio) targetEls.add(sharedVoiceAudio);
  if (activeVoiceAudioEl) targetEls.add(activeVoiceAudioEl);
  activeVoiceAudioEl = null;
  for (const el of targetEls) {
    el.onended = null;
    el.onerror = null;
    el.ontimeupdate = null;
    el.oncanplay = null;
    el.loop = false;
    try {
      el.pause();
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
  if (voiceWebAudioActive && voiceGainNode && voiceAudioCtx && (!activeVoiceAudioEl || activeVoiceAudioEl === sharedVoiceAudio)) {
    const targetGain = isMuted ? 0 : Math.min(1.85, Math.max(0.45, volume) * 1.45);
    voiceGainNode.gain.setTargetAtTime(targetGain, voiceAudioCtx.currentTime, 0.025);
    if (sharedVoiceAudio) sharedVoiceAudio.volume = 1;
    return;
  }
  const el = activeVoiceAudioEl || sharedVoiceAudio;
  if (el) {
    // Full broadcast vocal headroom on mobile native audio mode
    const mobileVol = isMuted ? 0 : volume > 0 ? 1.0 : 0;
    el.volume = mobileVol;
  }
}

export function pauseChancellorVoice(): void {
  voiceUserPaused = true;
  const el = activeVoiceAudioEl || sharedVoiceAudio;
  try {
    el?.pause();
  } catch { }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.pause();
    } catch { }
  }
}

export function resumeChancellorVoice(): void {
  voiceUserPaused = false;
  const el = activeVoiceAudioEl || sharedVoiceAudio;
  try {
    if (el && el.src && el.src !== SILENT_WAV_DATA_URI) {
      void el.play().catch(() => {});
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
 * Universal fallback client-side FM broadcast loudness mastering for any unmastered MP3/data URI
 * (server-generated WAV announcements are ALREADY mastered to -9 dBFS RMS on the server, so this
 * only runs for fallback MP3 streams or custom uploaded commercial spots).
 * Uses safe WebKit-compatible AudioContext decoding (never OfflineAudioContext(1,1,24000)) +
 * our exact pure-JS RMS loudness + soft-knee limiter DSP!
 */
async function buildBroadcastBoostedBlobUrl(rawSrc: string): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  // Already broadcast-mastered WAV from our server -> skip redundant re-processing (0ms!)
  if (rawSrc.startsWith('data:audio/wav')) return null;

  const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  const LiveAudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!OfflineCtx && !LiveAudioCtx) return null;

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
      const blob = await res.blob();
      if (blob.type === 'audio/wav') return null; // Already server-mastered WAV!
      arrayBuf = await blob.arrayBuffer();
    } else {
      return null;
    }

    // Use a valid 4096-frame OfflineAudioContext (Safari rejects length=1!) with LiveAudioCtx fallback
    const decodeAudio = async (buf: ArrayBuffer): Promise<AudioBuffer | null> => {
      if (OfflineCtx) {
        try {
          const ctx = new OfflineCtx(1, 4096, 24000);
          return await new Promise<AudioBuffer>((resolve, reject) => {
            const p = ctx.decodeAudioData(buf.slice(0), resolve, reject);
            if (p && typeof p.then === 'function') p.then(resolve, reject);
          });
        } catch {
          // Fall through to LiveAudioCtx decoder
        }
      }
      if (LiveAudioCtx) {
        const tmp = new LiveAudioCtx();
        try {
          return await new Promise<AudioBuffer>((resolve, reject) => {
            const p = tmp.decodeAudioData(buf.slice(0), resolve, reject);
            if (p && typeof p.then === 'function') p.then(resolve, reject);
          });
        } finally {
          void tmp.close().catch(() => {});
        }
      }
      return null;
    };

    const decoded = await decodeAudio(arrayBuf);
    if (!decoded || decoded.length < 100) return null;

    // Mix down to mono Float32Array and run identical broadcast RMS loudness + soft-knee limiter DSP
    const ch0 = decoded.getChannelData(0);
    const mono = new Float32Array(decoded.length);
    if (decoded.numberOfChannels > 1) {
      const ch1 = decoded.getChannelData(1);
      for (let i = 0; i < decoded.length; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;
    } else {
      mono.set(ch0);
    }

    masterBroadcastFloatSamples(mono, decoded.sampleRate);
    const wavBlob = encodeMonoWavBlob(mono, decoded.sampleRate);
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
  /**
   * Primary already-active OS audio element (used FIRST on Mobile iOS/Android so background
   * announcements swap `.src` directly onto the single active OS media session without ever
   * waking an idle secondary `<audio>` element that mobile browsers suspend in background tabs!).
   */
  primaryAudioElement?: HTMLAudioElement | null;
  /** Skip calling `el.pause()` before swapping `el.src` to preserve active iOS/Android background session */
  skipInitialPause?: boolean;
  /** Skip offline client-side audio mastering to guarantee ZERO `await`s before `el.play()` on mobile */
  skipClientMastering?: boolean;
  /**
   * Synchronous handoff callback executed INSIDE `el.onended` BEFORE Promise resolution.
   * Return `true` when the caller synchronously swapped `el.src = nextSongUrl` and called `el.play()`
   * right inside this stack frame so mobile OSes NEVER suspend the background audio session between
   * an announcement ending and the next song starting!
   */
  onEndedSync?: (el: HTMLAudioElement) => boolean;
  /** Optional fallback unlocked audio element */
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
      el.oncanplay = null;
      el.loop = false;
      if (!params.skipInitialPause) {
        try {
          el.pause();
        } catch { }
      }

      activeVoiceAudioEl = el;
      voicePlayingActive = true;
      voiceUserPaused = false;
      el.muted = Boolean(params.isMuted);
      el.volume = voiceWebAudioActive && el === sharedVoiceAudio ? 1 : vol;
      el.src = playableSrc;
      if (!params.skipInitialPause) {
        el.load();
      }

      let settled = false;
      let nearEndFired = false;
      let startedPlayback = false;
      let playRetryCount = 0;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let startWatchdog: ReturnType<typeof setTimeout> | null = null;

      const done = (ok: boolean, err?: string, preserveElementHandlers = false) => {
        if (settled) return;
        settled = true;
        voicePlayingActive = false;
        if (activeVoiceAudioEl === el) {
          activeVoiceAudioEl = null;
        }
        clearTimeout(watchdog);
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (startWatchdog) {
          clearTimeout(startWatchdog);
          startWatchdog = null;
        }
        if (!preserveElementHandlers) {
          el.onended = null;
          el.onerror = null;
          el.ontimeupdate = null;
          el.oncanplay = null;
        }
        if (activeCancelResolver === onCancel) {
          activeCancelResolver = null;
        }
        resolve({ ok, err });
      };
      const onCancel = () => {
        el.loop = false;
        try {
          el.pause();
        } catch { }
        done(false, 'Cancelled');
      };
      activeCancelResolver = onCancel;

      const watchdog = setTimeout(() => done(true), 60_000);
      // Detect silent background play() hang: if audio hasn't progressed after 4.5s, kick once then fail cleanly
      startWatchdog = setTimeout(() => {
        if (settled || startedPlayback || myToken !== activePlaybackToken) return;
        if (el.currentTime > 0.05 && !el.paused) {
          startedPlayback = true;
          return;
        }
        if (playRetryCount < 2) {
          playRetryCount += 1;
          try {
            void el.play().catch(() => {});
          } catch {}
          startWatchdog = setTimeout(() => {
            if (!settled && !startedPlayback && el.currentTime <= 0.05) {
              done(false, 'Audio playback stalled waiting to start in background');
            }
          }, 3500);
        } else {
          done(false, 'Audio playback stalled waiting to start in background');
        }
      }, 4500);

      el.ontimeupdate = () => {
        if (el.currentTime > 0.05) {
          startedPlayback = true;
        }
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
        startedPlayback = true;
        if (!nearEndFired && fireNearEndEarly && params.onNearEnd) {
          nearEndFired = true;
          try {
            params.onNearEnd();
          } catch { }
        }
        // Clear voice handlers BEFORE synchronous handoff so the caller can immediately
        // attach the next song's onended/onerror and call el.src = next; el.play() in this
        // exact same call stack without losing the mobile OS background audio session!
        el.onended = null;
        el.onerror = null;
        el.ontimeupdate = null;
        el.oncanplay = null;
        voicePlayingActive = false;
        if (activeVoiceAudioEl === el) {
          activeVoiceAudioEl = null;
        }
        let handedOff = false;
        if (params.onEndedSync) {
          try {
            handedOff = params.onEndedSync(el) === true;
          } catch {
            handedOff = false;
          }
        }
        done(true, undefined, handedOff);
      };
      el.onerror = () => done(false, 'Audio decode/network error');

      const tryPlay = () => {
        if (settled || myToken !== activePlaybackToken) return;
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            startedPlayback = true;
          }).catch((playErr: any) => {
            if (settled || myToken !== activePlaybackToken) return;
            const errMsg = playErr?.message || playErr?.name || 'Playback blocked';
            if (playRetryCount < 2 && /abort|interrupt|notready|load/i.test(errMsg)) {
              playRetryCount += 1;
              el.oncanplay = () => {
                el.oncanplay = null;
                if (!settled && !startedPlayback && el.paused && myToken === activePlaybackToken) {
                  tryPlay();
                }
              };
              retryTimer = setTimeout(tryPlay, 140);
              return;
            }
            done(false, errMsg);
          });
        }
      };

      tryPlay();
    });

  if (rawUrl) {
    const primaryEl = params.primaryAudioElement || getSharedVoiceAudio();
    if (primaryEl) {
      const myToken = ++activePlaybackToken;
      releaseActiveBlobUrl();

      let playableSrc = rawUrl;
      const isDataUri = rawUrl.startsWith('data:audio/');
      const isPredecodedBlob = rawUrl.startsWith('blob:');

      // CRITICAL MOBILE BACKGROUND FIX:
      // Pre-decoded `blob:` URLs (already server-mastered WAV!) and `data:audio/wav` URIs MUST
      // NEVER hit an `await` (like `fetch(blobUrl)` or `setTimeout`) before `el.play()`.
      // Zero `await`s guarantees `el.src = playableSrc; el.play()` runs SYNCHRONOUSLY inside
      // the previous song's `onended` stack so iOS/Android NEVER suspend the background tab!
      if (
        !params.skipClientMastering &&
        !isPredecodedBlob &&
        isDataUri &&
        !rawUrl.startsWith('data:audio/wav')
      ) {
        const boostedUrl = await Promise.race([
          buildBroadcastBoostedBlobUrl(rawUrl),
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

      const fireNearEnd = !params.primaryAudioElement;
      let audioResult = await attemptPlayOnElement(primaryEl, playableSrc, myToken, fireNearEnd);

      // Mobile PWA locked-screen rescue: if primary failed, fall back cleanly to alternate element!
      const fallbackEl =
        params.fallbackAudioElement && params.fallbackAudioElement !== primaryEl
          ? params.fallbackAudioElement
          : params.primaryAudioElement && sharedVoiceAudio && sharedVoiceAudio !== primaryEl
            ? sharedVoiceAudio
            : null;
      if (
        !audioResult.ok &&
        audioResult.err !== 'Cancelled' &&
        myToken === activePlaybackToken &&
        fallbackEl
      ) {
        audioResult = await attemptPlayOnElement(fallbackEl, playableSrc, myToken, false);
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
