/**
 * ChanceTEK One — Real-Time Browser Voice Capture Engine
 *
 * Capabilities:
 * - Microphone permission probing & graceful error guidance
 * - Cross-browser MediaRecorder MIME negotiation (Chrome/Edge WebM Opus + Safari/iOS MP4)
 * - Web Audio API AnalyserNode real-time 24-bar waveform visualization
 * - Adaptive Voice Activity Detection (VAD) + Automatic Speech Endpoint Detection
 * - Clean instant cancellation & zero-leak MediaStream/AudioContext teardown
 */

export interface VoiceCaptureResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
  hadSpeech: boolean;
}

export interface VoiceCaptureOptions {
  handsFreeAutoStop: boolean;
  maxDurationMs?: number;
  silenceEndpointMs?: number;
  onWaveform?: (bars: number[]) => void;
  onSpeechDetected?: () => void;
  onComplete: (result: VoiceCaptureResult) => void;
  onError: (message: string) => void;
}

export function pickSupportedAudioMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore unsupported probe
    }
  }
  return '';
}

export async function queryMicrophonePermission(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  if (typeof navigator === 'undefined') return 'unknown';
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
        return status.state;
      }
    }
  } catch {
    // Safari / Firefox fallback
  }
  return 'unknown';
}

export class VoiceCaptureController {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private speechStarted = false;
  private lastSpeechAt = 0;
  private cancelled = false;
  private stopping = false;
  private noiseFloor = 0.014;

  public async start(options: VoiceCaptureOptions): Promise<void> {
    this.cancelled = false;
    this.stopping = false;
    this.chunks = [];
    this.speechStarted = false;
    this.noiseFloor = 0.014;

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      options.onError('Microphone capture is not supported in this browser. You can still type your request below.');
      return;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err: any) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        options.onError(
          'Microphone permission was denied. Please enable microphone access in your browser site settings to use voice commands.'
        );
      } else if (name === 'NotFoundError') {
        options.onError('No microphone was detected on this device. Connect a mic or type your request.');
      } else {
        options.onError('Unable to access your microphone right now. Please check browser permissions.');
      }
      return;
    }

    if (this.cancelled) {
      this.cleanup();
      return;
    }

    const mimeType = pickSupportedAudioMimeType();
    try {
      this.mediaRecorder = mimeType
        ? new MediaRecorder(this.stream, { mimeType })
        : new MediaRecorder(this.stream);
    } catch {
      this.mediaRecorder = new MediaRecorder(this.stream);
    }

    const effectiveMime = this.mediaRecorder.mimeType || mimeType || 'audio/webm';
    this.startedAt = Date.now();
    this.lastSpeechAt = this.startedAt;

    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    this.mediaRecorder.onstop = () => {
      const wasCancelled = this.cancelled;
      const durationSec = Math.max(0.2, (Date.now() - this.startedAt) / 1000);
      const blob = new Blob(this.chunks, { type: effectiveMime });
      const hadSpeech = this.speechStarted;
      this.cleanup();

      if (!wasCancelled) {
        options.onComplete({
          blob,
          mimeType: effectiveMime,
          durationSec,
          hadSpeech,
        });
      }
    };

    this.mediaRecorder.onerror = () => {
      this.cleanup();
      options.onError('Voice recording stopped unexpectedly. Please tap the mic and try again.');
    };

    // Set up Web Audio Analyser for real-time waveform + adaptive VAD endpointing
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        const source = this.audioCtx.createMediaStreamSource(this.stream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.72;
        source.connect(this.analyser);

        const freqData = new Uint8Array(this.analyser.frequencyBinCount);
        const timeData = new Uint8Array(this.analyser.fftSize);
        const silenceEndpointMs = options.silenceEndpointMs ?? 1550;

        const tick = () => {
          if (this.cancelled || this.stopping || !this.analyser) return;

          this.analyser.getByteFrequencyData(freqData);
          this.analyser.getByteTimeDomainData(timeData);

          // Compute RMS energy for adaptive Voice Activity Detection
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i++) {
            const normSample = (timeData[i] - 128) / 128;
            sumSq += normSample * normSample;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          const elapsed = Date.now() - this.startedAt;

          // Calibrate background noise floor during first 350ms
          if (elapsed < 350) {
            this.noiseFloor = Math.max(0.01, Math.min(0.06, this.noiseFloor * 0.8 + rms * 0.2));
          }

          const speechThreshold = Math.max(0.022, this.noiseFloor * 2.15);
          if (rms > speechThreshold) {
            if (!this.speechStarted) {
              this.speechStarted = true;
              options.onSpeechDetected?.();
            }
            this.lastSpeechAt = Date.now();
          }

          // Emit 24 responsive waveform bars (0.06 .. 1.0)
          if (options.onWaveform) {
            const bars: number[] = [];
            const usableBins = Math.min(freqData.length, 64);
            const step = Math.max(1, Math.floor(usableBins / 24));
            for (let b = 0; b < 24; b++) {
              const raw = freqData[b * step] || 0;
              bars.push(Math.max(0.08, Math.min(1, raw / 185)));
            }
            options.onWaveform(bars);
          }

          // Automatic speech endpoint detection (VAD)
          if (
            options.handsFreeAutoStop &&
            this.speechStarted &&
            elapsed > 950 &&
            Date.now() - this.lastSpeechAt > silenceEndpointMs
          ) {
            this.stop();
            return;
          }

          this.rafId = requestAnimationFrame(tick);
        };

        this.rafId = requestAnimationFrame(tick);
      }
    } catch {
      // Waveform unavailable; MediaRecorder still works cleanly
    }

    this.mediaRecorder.start(250);

    // Hard safety cap (25 seconds max single voice turn)
    const maxMs = options.maxDurationMs ?? 25_000;
    this.maxTimer = setTimeout(() => {
      if (!this.stopping && !this.cancelled) {
        this.stop();
      }
    }, maxMs);
  }

  public stop(): void {
    if (this.stopping) return;
    this.stopping = true;
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        this.cleanup();
      }
    } else {
      this.cleanup();
    }
  }

  public cancel(): void {
    this.cancelled = true;
    this.stop();
  }

  private cleanup(): void {
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      this.stream = null;
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {}
      this.audioCtx = null;
    }
    this.analyser = null;
    this.mediaRecorder = null;
  }
}

