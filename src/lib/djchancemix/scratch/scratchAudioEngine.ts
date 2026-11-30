/**
 * DJChanceMix — Real-Time Scratch Audio Processor & Mobile-Safe Compact PCM Manager
 *
 * Connects a dedicated bidirectional audio scratch engine directly into each deck's
 * existing Web Audio channel strip (before LUFS Normalization, Bass EQ, Deck Trim,
 * Crossfader, Master DJ Filter, and Brickwall Limiter).
 *
 * CRITICAL MOBILE STABILITY ARCHITECTURE (Eliminates iOS Safari & Android OOM Crashes):
 * - Quantizes & downsamples decoded audio immediately into compact 22,050 Hz 16-bit Int16 PCM
 *   (~10 MB mono on mobile vs ~92 MB 48 kHz Float32 stereo — a ~90% RAM reduction!), then
 *   immediately discards the raw AudioBuffer so GC reclaims memory right away.
 * - Serializes all `decodeAudioData()` calls through a single queue (never decodes 2+ full
 *   MP3s concurrently on mobile).
 * - Rejects oversized files (>35 MB) from eager scratch buffering so memory stays rock-solid.
 * - LRU buffer cache stores compact `CompactScratchBuffer` (~10 MB) capped at 1 on mobile, 2 on desktop.
 */

import { DeckId, DJTrackSource } from '@/types/djchancemix';
import { resolveAuthorizedPlayableUrl } from '../audioSourceProvider';

export type ScratchEngineKind = 'audioworklet' | 'script-fallback' | 'html-fallback';

export interface CompactScratchBuffer {
  left: Int16Array;
  right: Int16Array | null; // null => mono (worklet shares left across L+R, saving 50% RAM!)
  sampleRate: number;
  durationSec: number;
}

export function isMobileOrConstrainedDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isTouchDevice =
    /iPhone|iPad|iPod|Android|Mobile|Silk|Kindle/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const lowRam =
    typeof (navigator as any).deviceMemory === 'number' &&
    (navigator as any).deviceMemory <= 4;
  return isTouchDevice || lowRam;
}

/**
 * Downsamples & quantizes a Web Audio `AudioBuffer` into ultra-compact 16-bit Int16 PCM.
 * Cuts RAM per 4-minute song from ~92 MB (48kHz stereo Float32) down to ~10.5 MB (22kHz mono Int16)!
 */
export function compactAudioBufferForScratch(
  buffer: AudioBuffer,
  options?: { targetSampleRate?: number; mono?: boolean; maxDurationSec?: number }
): CompactScratchBuffer {
  const srcRate = buffer.sampleRate || 44100;
  const maxDur = options?.maxDurationSec ?? 480; // cap at 8 minutes to prevent runaway OOM on hour-long DJ sets
  const effectiveDuration = Math.min(buffer.duration, maxDur);
  const srcLen = Math.min(buffer.length, Math.floor(effectiveDuration * srcRate));
  const targetRate = Math.min(srcRate, options?.targetSampleRate ?? 22050);
  const ratio = srcRate / targetRate;
  const outLen = Math.max(4, Math.floor(srcLen / ratio));
  const isMono = options?.mono ?? true;

  const ch0 = buffer.getChannelData(0);
  const hasSecondCh = buffer.numberOfChannels > 1;
  const ch1 = hasSecondCh ? buffer.getChannelData(1) : null;

  const left = new Int16Array(outLen);
  if (isMono || !ch1) {
    for (let i = 0; i < outLen; i++) {
      const srcIdx = Math.min(srcLen - 1, Math.floor(i * ratio));
      const sample = ch1 ? (ch0[srcIdx] + ch1[srcIdx]) * 0.5 : ch0[srcIdx];
      const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
      left[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return {
      left,
      right: null,
      sampleRate: targetRate,
      durationSec: outLen / targetRate,
    };
  }

  const right = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = Math.min(srcLen - 1, Math.floor(i * ratio));
    const sL = ch0[srcIdx] < -1 ? -1 : ch0[srcIdx] > 1 ? 1 : ch0[srcIdx];
    const sR = ch1[srcIdx] < -1 ? -1 : ch1[srcIdx] > 1 ? 1 : ch1[srcIdx];
    left[i] = sL < 0 ? Math.round(sL * 32768) : Math.round(sL * 32767);
    right[i] = sR < 0 ? Math.round(sR * 32768) : Math.round(sR * 32767);
  }
  return {
    left,
    right,
    sampleRate: targetRate,
    durationSec: outLen / targetRate,
  };
}

const decodedBufferCache = new Map<string, CompactScratchBuffer>();
const inFlightDecodes = new Map<string, Promise<CompactScratchBuffer | null>>();
const loadedWorkletContexts = new WeakSet<AudioContext>();
const loadingWorkletContexts = new WeakMap<AudioContext, Promise<boolean>>();

// Global serialization lock so two huge MP3s NEVER call `decodeAudioData()` at the exact same instant!
let decodeQueueTail: Promise<unknown> = Promise.resolve();
function withSerialDecodeLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = decodeQueueTail.then(fn, fn);
  decodeQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getMaxCachedBuffers(): number {
  return isMobileOrConstrainedDevice() ? 1 : 2;
}

function cacheBufferLru(trackId: string, buf: CompactScratchBuffer) {
  const maxCached = getMaxCachedBuffers();
  if (decodedBufferCache.has(trackId)) {
    decodedBufferCache.delete(trackId);
  }
  if (maxCached <= 0) return;
  decodedBufferCache.set(trackId, buf);
  while (decodedBufferCache.size > maxCached) {
    const oldestKey = decodedBufferCache.keys().next().value;
    if (!oldestKey) break;
    decodedBufferCache.delete(oldestKey);
  }
}

export function getCachedDeckAudioBuffer(trackId: string): CompactScratchBuffer | null {
  return decodedBufferCache.get(trackId) || null;
}

export function clearDecodedScratchCache(): void {
  decodedBufferCache.clear();
}

const MAX_SCRATCH_FETCH_BYTES = 35 * 1024 * 1024; // 35 MB safety ceiling

/**
 * Decodes an authorized DJTrackSource into a mobile-safe compact 16-bit PCM scratch buffer.
 * Immediately frees the large decoded `AudioBuffer` after compacting so mobile Safari never OOMs.
 */
export async function decodeTrackAudioBuffer(
  audioCtx: AudioContext,
  track: DJTrackSource
): Promise<CompactScratchBuffer | null> {
  const existing = decodedBufferCache.get(track.id);
  if (existing) {
    cacheBufferLru(track.id, existing);
    return existing;
  }

  const pending = inFlightDecodes.get(track.id);
  if (pending) return pending;

  const task = withSerialDecodeLock(async (): Promise<CompactScratchBuffer | null> => {
    try {
      let arrayBuffer: ArrayBuffer;
      if (track.sourceType === 'local-file' && track.localFile) {
        if (track.localFile.size > MAX_SCRATCH_FETCH_BYTES) return null;
        arrayBuffer = await track.localFile.arrayBuffer();
      } else {
        const url = await resolveAuthorizedPlayableUrl(track);
        const res = await fetch(url, { mode: 'cors' });
        if (!res.ok) return null;
        const contentLen = Number(res.headers.get('content-length') || 0);
        if (contentLen > MAX_SCRATCH_FETCH_BYTES) return null;
        arrayBuffer = await res.arrayBuffer();
        if (arrayBuffer.byteLength > MAX_SCRATCH_FETCH_BYTES) return null;
      }

      // Pass ArrayBuffer directly (no `.slice(0)` RAM doubling!) and compact immediately
      const decoded = await audioCtx.decodeAudioData(arrayBuffer);
      const mobile = isMobileOrConstrainedDevice();
      const compact = compactAudioBufferForScratch(decoded, {
        targetSampleRate: mobile ? 22050 : 24000,
        mono: mobile,
        maxDurationSec: mobile ? 420 : 600,
      });

      cacheBufferLru(track.id, compact);
      return compact;
    } catch (err) {
      console.warn(`[DJChanceMix Scratch] PCM decode fallback for "${track.title}":`, err);
      return null;
    }
  });

  inFlightDecodes.set(track.id, task);
  try {
    return await task;
  } finally {
    inFlightDecodes.delete(track.id);
  }
}

/**
 * Loads `/worklets/dj-scratch-processor.js` once per `AudioContext`.
 */
export async function ensureScratchWorkletLoaded(audioCtx: AudioContext): Promise<boolean> {
  if (loadedWorkletContexts.has(audioCtx)) return true;
  if (!audioCtx.audioWorklet || typeof audioCtx.audioWorklet.addModule !== 'function') {
    return false;
  }

  const existing = loadingWorkletContexts.get(audioCtx);
  if (existing) return existing;

  const loader = audioCtx.audioWorklet
    .addModule('/worklets/dj-scratch-processor.js')
    .then(() => {
      loadedWorkletContexts.add(audioCtx);
      return true;
    })
    .catch((err) => {
      console.warn('[DJChanceMix Scratch] AudioWorklet module unavailable, using fallback:', err);
      return false;
    });

  loadingWorkletContexts.set(audioCtx, loader);
  return loader;
}

/**
 * Per-deck bidirectional real-time scratch node wrapper (Deck A or Deck B).
 * Connects directly into the deck's existing Web Audio channel strip.
 */
export class DeckScratchProcessorNode {
  public readonly deckId: DeckId;
  private audioCtx: AudioContext;
  private outputTarget: AudioNode;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;

  private engineKind: ScratchEngineKind = 'html-fallback';
  private loadedTrackId: string | null = null;
  private bufferDurationSec = 0;
  private bufferSampleRate = 22050;
  private isActive = false;

  // Fallback ScriptProcessor state (only allocated if AudioWorklet is unsupported)
  private fbLeft: Int16Array | null = null;
  private fbRight: Int16Array | null = null;
  private fbPlayhead = 0;
  private fbTargetRate = 0;
  private fbCurrentRate = 0;
  private fbTargetGate = 1;
  private fbCurrentGate = 1;
  private fbActiveGain = 0;

  private lastReportedPositionSec = 0;
  private onPositionUpdate?: (positionSec: number, rate: number) => void;

  constructor(
    deckId: DeckId,
    audioCtx: AudioContext,
    outputTarget: AudioNode,
    onPositionUpdate?: (positionSec: number, rate: number) => void
  ) {
    this.deckId = deckId;
    this.audioCtx = audioCtx;
    this.outputTarget = outputTarget;
    this.onPositionUpdate = onPositionUpdate;
  }

  public async initialize(): Promise<ScratchEngineKind> {
    if (this.workletNode) return 'audioworklet';
    if (this.scriptNode) return 'script-fallback';

    const workletOk = await ensureScratchWorkletLoaded(this.audioCtx);
    if (workletOk && typeof AudioWorkletNode !== 'undefined') {
      try {
        const node = new AudioWorkletNode(this.audioCtx, 'dj-scratch-processor', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        node.port.onmessage = (evt) => {
          const msg = evt.data;
          if (!msg) return;
          if (msg.type === 'pos' && typeof msg.positionSec === 'number') {
            this.lastReportedPositionSec = msg.positionSec;
            this.onPositionUpdate?.(msg.positionSec, msg.rate || 0);
          } else if (msg.type === 'disengaged' && typeof msg.positionSec === 'number') {
            this.lastReportedPositionSec = msg.positionSec;
          }
        };
        node.connect(this.outputTarget);
        this.workletNode = node;
        this.engineKind = 'audioworklet';
        return this.engineKind;
      } catch (err) {
        console.warn('[DJChanceMix Scratch] AudioWorkletNode creation failed:', err);
      }
    }

    // Fallback A: ScriptProcessorNode with genuine forward/reverse PCM interpolation
    try {
      const sp = this.audioCtx.createScriptProcessor(1024, 0, 2);
      sp.onaudioprocess = (evt) => this.processScriptFallback(evt);
      sp.connect(this.outputTarget);
      this.scriptNode = sp;
      this.engineKind = 'script-fallback';
      return this.engineKind;
    } catch {
      this.engineKind = 'html-fallback';
      return this.engineKind;
    }
  }

  public getEngineKind(): ScratchEngineKind {
    return this.engineKind;
  }

  public hasBufferFor(trackId: string | null): boolean {
    return Boolean(trackId && this.loadedTrackId === trackId && this.bufferDurationSec > 0);
  }

  public getPositionSec(): number {
    return this.lastReportedPositionSec;
  }

  public getDurationSec(): number {
    return this.bufferDurationSec;
  }

  public loadAudioBuffer(trackId: string, buffer: CompactScratchBuffer) {
    this.loadedTrackId = trackId;
    this.bufferDurationSec = buffer.durationSec;
    this.bufferSampleRate = buffer.sampleRate;

    // Copy compact Int16Array (only ~10 MB!) and transfer directly to worklet thread
    const leftCopy = new Int16Array(buffer.left);
    const rightCopy = buffer.right ? new Int16Array(buffer.right) : null;

    if (this.workletNode) {
      const transferables: Transferable[] = rightCopy
        ? [leftCopy.buffer, rightCopy.buffer]
        : [leftCopy.buffer];
      this.workletNode.port.postMessage(
        {
          type: 'load-buffer',
          left: leftCopy,
          right: rightCopy,
          sampleRate: buffer.sampleRate,
        },
        transferables
      );
    } else if (this.scriptNode) {
      this.fbLeft = leftCopy;
      this.fbRight = rightCopy;
      this.fbPlayhead = 0;
    }
  }

  public clearBuffer() {
    this.loadedTrackId = null;
    this.bufferDurationSec = 0;
    this.isActive = false;
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ type: 'clear-buffer' });
      } catch {}
    }
    this.fbLeft = null;
    this.fbRight = null;
  }

  public engage(positionSec: number, initialRate = 0, initialGate = 1.0) {
    if (this.bufferDurationSec <= 0) return;
    this.isActive = true;
    const clampedPos = Math.max(0, Math.min(this.bufferDurationSec - 0.05, positionSec));
    this.lastReportedPositionSec = clampedPos;

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'engage',
        positionSec: clampedPos,
        rate: initialRate,
        gate: initialGate,
      });
    } else if (this.scriptNode) {
      this.fbPlayhead = clampedPos * this.bufferSampleRate;
      this.fbTargetRate = initialRate;
      this.fbCurrentRate = initialRate;
      this.fbTargetGate = initialGate;
      this.fbCurrentGate = initialGate;
    }
  }

  public updateControl(params: { rate?: number; gate?: number; positionSec?: number }) {
    if (!this.isActive) return;

    if (typeof params.positionSec === 'number') {
      this.lastReportedPositionSec = Math.max(
        0,
        Math.min(this.bufferDurationSec - 0.05, params.positionSec)
      );
    }

    if (this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'control',
        rate: params.rate,
        gate: params.gate,
        positionSec: params.positionSec,
      });
    } else if (this.scriptNode) {
      if (typeof params.rate === 'number') {
        this.fbTargetRate = Math.max(-14, Math.min(14, params.rate));
      }
      if (typeof params.gate === 'number') {
        this.fbTargetGate = Math.max(0, Math.min(1, params.gate));
      }
      if (typeof params.positionSec === 'number') {
        this.fbPlayhead = Math.max(
          0,
          Math.min((this.fbLeft?.length || 2) - 2, params.positionSec * this.bufferSampleRate)
        );
      }
    }
  }

  public disengage(): number {
    this.isActive = false;
    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ type: 'disengage' });
      } catch {}
    } else if (this.scriptNode) {
      this.fbTargetRate = 0;
    }
    return this.lastReportedPositionSec;
  }

  private processScriptFallback(evt: AudioProcessingEvent) {
    const outL = evt.outputBuffer.getChannelData(0);
    const outR = evt.outputBuffer.getChannelData(1);
    const len = outL.length;

    if (!this.fbLeft || this.fbLeft.length < 4 || (!this.isActive && this.fbActiveGain < 0.0002)) {
      outL.fill(0);
      outR.fill(0);
      return;
    }

    const bufLen = this.fbLeft.length;
    const maxIdx = bufLen - 2;
    const targetGain = this.isActive ? 1.0 : 0.0;
    const ratio = this.bufferSampleRate / this.audioCtx.sampleRate;
    const invInt16 = 1 / 32768;

    for (let i = 0; i < len; i++) {
      this.fbCurrentRate += (this.fbTargetRate - this.fbCurrentRate) * 0.015;
      this.fbActiveGain += (targetGain - this.fbActiveGain) * 0.01;
      this.fbCurrentGate += (this.fbTargetGate - this.fbCurrentGate) * 0.025;

      const effRate = Math.abs(this.fbCurrentRate) < 0.004 ? 0 : this.fbCurrentRate;
      const motionGain = Math.min(1.0, Math.abs(effRate) * 14);
      const g = this.fbActiveGain * this.fbCurrentGate * motionGain;

      const i1 = Math.floor(this.fbPlayhead);
      const frac = this.fbPlayhead - i1;
      const i2 = i1 + 1 < bufLen ? i1 + 1 : bufLen - 1;

      if (g > 0.0001) {
        const sL = (this.fbLeft[i1] + (this.fbLeft[i2] - this.fbLeft[i1]) * frac) * invInt16;
        const sR = this.fbRight
          ? (this.fbRight[i1] + (this.fbRight[i2] - this.fbRight[i1]) * frac) * invInt16
          : sL;
        outL[i] = sL * g;
        outR[i] = sR * g;
      } else {
        outL[i] = 0;
        outR[i] = 0;
      }

      this.fbPlayhead = Math.max(0, Math.min(maxIdx, this.fbPlayhead + effRate * ratio));
    }

    if (this.isActive) {
      this.lastReportedPositionSec = this.fbPlayhead / this.bufferSampleRate;
      this.onPositionUpdate?.(this.lastReportedPositionSec, this.fbCurrentRate);
    }
  }

  public dispose() {
    this.isActive = false;
    try {
      this.workletNode?.disconnect();
    } catch {}
    try {
      this.scriptNode?.disconnect();
    } catch {}
    this.workletNode = null;
    this.scriptNode = null;
    this.fbLeft = null;
    this.fbRight = null;
  }
}
