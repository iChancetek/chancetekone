/**
 * DJChanceMix — Real-Time Bidirectional AudioWorklet Scratch Processor
 *
 * Runs completely off the main UI thread on the Web Audio rendering thread.
 * Supports:
 * - True forward AND reverse audio playback at any signed speed (-12x .. +12x)
 * - 4-point Catmull-Rom / Hermite cubic interpolation (preserves high-frequency clarity during slow drags & fast chirps)
 * - Per-sample rate & gain smoothing (eliminates zipper noise, clicks, and pops)
 * - Zero-latency fader gate (1.5ms ramp) for Chirp, Transform, and Flare cuts
 * - Click-free needle drops and seamless engage/disengage envelopes
 */

class DJScratchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = null;
    this.right = null;
    this.isInt16 = false;
    this.bufferLength = 0;
    this.bufferSampleRate = sampleRate;
    this.rateRatio = 1.0;

    // 64-bit float sample playhead for sub-sample precision
    this.playhead = 0;
    this.active = false;
    this.targetRate = 0;
    this.currentRate = 0;

    // Smooth engage/disengage envelope (prevents clicks/pops on touch & release)
    this.targetActiveGain = 0;
    this.currentActiveGain = 0;

    // Razor-sharp fader gate for Transform / Chirp / Flare cuts
    this.targetGate = 1.0;
    this.currentGate = 1.0;

    // Brief needle-drop dip envelope to eliminate discontinuities on jumps
    this.jumpFadeSamples = 0;
    this.jumpFadeTotal = Math.max(32, Math.floor(sampleRate * 0.003));
    this.pendingSeekSample = -1;

    // Telemetry throttle (~50Hz while active)
    this.samplesSinceTelemetry = 0;
    this.telemetryInterval = Math.max(256, Math.floor(sampleRate / 50));

    this.port.onmessage = (evt) => this.handleMessage(evt.data);
  }

  handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'load-buffer': {
        const isI16 = msg.left instanceof Int16Array;
        const isF32 = msg.left instanceof Float32Array;
        this.isInt16 = isI16;
        this.left = isI16 || isF32 ? msg.left : null;
        if (isI16) {
          this.right = msg.right instanceof Int16Array ? msg.right : this.left;
        } else {
          this.right = msg.right instanceof Float32Array ? msg.right : this.left;
        }
        this.bufferLength = this.left ? this.left.length : 0;
        this.bufferSampleRate = msg.sampleRate || sampleRate;
        this.rateRatio = this.bufferSampleRate / sampleRate;
        this.playhead = 0;
        this.currentRate = 0;
        this.targetRate = 0;
        this.active = false;
        this.targetActiveGain = 0;
        this.currentActiveGain = 0;
        break;
      }

      case 'clear-buffer': {
        this.left = null;
        this.right = null;
        this.isInt16 = false;
        this.bufferLength = 0;
        this.active = false;
        this.targetActiveGain = 0;
        this.currentActiveGain = 0;
        break;
      }

      case 'engage': {
        if (this.bufferLength === 0) return;
        const posSec = typeof msg.positionSec === 'number' ? msg.positionSec : 0;
        const clampedSample = Math.max(
          0,
          Math.min(this.bufferLength - 2, posSec * this.bufferSampleRate)
        );
        this.playhead = clampedSample;
        this.targetRate = typeof msg.rate === 'number' ? msg.rate : 0;
        this.currentRate = this.targetRate;
        this.targetGate = typeof msg.gate === 'number' ? msg.gate : 1.0;
        this.currentGate = this.targetGate;
        this.active = true;
        this.targetActiveGain = 1.0;
        break;
      }

      case 'control': {
        if (typeof msg.rate === 'number' && Number.isFinite(msg.rate)) {
          this.targetRate = Math.max(-14, Math.min(14, msg.rate));
        }
        if (typeof msg.gate === 'number' && Number.isFinite(msg.gate)) {
          this.targetGate = Math.max(0, Math.min(1, msg.gate));
        }
        if (typeof msg.positionSec === 'number' && Number.isFinite(msg.positionSec)) {
          // Click-free seek / needle drop
          const targetSample = Math.max(
            0,
            Math.min(Math.max(0, this.bufferLength - 2), msg.positionSec * this.bufferSampleRate)
          );
          if (Math.abs(targetSample - this.playhead) > this.bufferSampleRate * 0.04) {
            this.pendingSeekSample = targetSample;
            this.jumpFadeSamples = this.jumpFadeTotal;
          } else {
            this.playhead = targetSample;
          }
        }
        break;
      }

      case 'disengage': {
        this.targetActiveGain = 0;
        this.targetRate = 0;
        this.active = false;
        this.port.postMessage({
          type: 'disengaged',
          positionSec: this.bufferSampleRate > 0 ? this.playhead / this.bufferSampleRate : 0,
        });
        break;
      }
    }
  }

  /**
   * 4-point Hermite cubic interpolation at fractional sample index `idx`.
   * Supports both 32-bit Float32Array and ultra-compact 16-bit Int16Array PCM (75% less mobile RAM!).
   */
  sampleCubic(buf, idx) {
    const len = this.bufferLength;
    const i1 = Math.floor(idx);
    const frac = idx - i1;
    const i0 = i1 > 0 ? i1 - 1 : 0;
    const i2 = i1 + 1 < len ? i1 + 1 : len - 1;
    const i3 = i1 + 2 < len ? i1 + 2 : len - 1;

    const scale = this.isInt16 ? 1 / 32768 : 1;
    const y0 = buf[i0] * scale;
    const y1 = buf[i1] * scale;
    const y2 = buf[i2] * scale;
    const y3 = buf[i3] * scale;

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const blockSize = outL.length;

    if (!this.left || this.bufferLength < 4 || (!this.active && this.currentActiveGain < 0.0002)) {
      for (let i = 0; i < blockSize; i++) {
        outL[i] = 0;
        if (outR !== outL) outR[i] = 0;
      }
      return true;
    }

    // Smoothing coefficients per sample
    const rateSmooth = 0.012; // ~1.8ms at 44.1kHz — snappy scratch attack with zero zipper artifacts
    const envSmooth = 0.009; // ~2.5ms de-click engage/disengage ramp
    const gateSmooth = 0.024; // ~0.9ms razor-sharp DJ fader cut without pops
    const maxSampleIdx = this.bufferLength - 2;

    for (let i = 0; i < blockSize; i++) {
      this.currentRate += (this.targetRate - this.currentRate) * rateSmooth;
      this.currentActiveGain += (this.targetActiveGain - this.currentActiveGain) * envSmooth;
      this.currentGate += (this.targetGate - this.currentGate) * gateSmooth;

      // Handle click-free needle drop fade-out -> jump -> fade-in
      let jumpGain = 1.0;
      if (this.jumpFadeSamples > 0) {
        this.jumpFadeSamples--;
        const half = this.jumpFadeTotal * 0.5;
        if (this.jumpFadeSamples >= half) {
          jumpGain = (this.jumpFadeSamples - half) / half;
          if (this.jumpFadeSamples === Math.floor(half) && this.pendingSeekSample >= 0) {
            this.playhead = this.pendingSeekSample;
            this.pendingSeekSample = -1;
          }
        } else {
          jumpGain = 1.0 - this.jumpFadeSamples / half;
        }
      }

      // Near-zero velocity stops platter cleanly (avoid sub-audible DC drift)
      const effRate = Math.abs(this.currentRate) < 0.003 ? 0 : this.currentRate;

      // Soft boundary mute if playhead hits exact start/end of record
      let edgeGain = 1.0;
      if (this.playhead <= 1 && effRate < 0) edgeGain = 0;
      if (this.playhead >= maxSampleIdx && effRate > 0) edgeGain = 0;

      // Scale gain gently down when stalled at 0 velocity so held vinyl stays clean and silent
      const motionGain = Math.min(1.0, Math.abs(effRate) * 14);
      const totalGain = this.currentActiveGain * this.currentGate * jumpGain * edgeGain * motionGain;

      if (totalGain > 0.0001) {
        const sL = this.sampleCubic(this.left, this.playhead);
        const sR = this.right === this.left ? sL : this.sampleCubic(this.right, this.playhead);
        outL[i] = sL * totalGain;
        if (outR !== outL) outR[i] = sR * totalGain;
      } else {
        outL[i] = 0;
        if (outR !== outL) outR[i] = 0;
      }

      // Advance (or reverse!) playhead in buffer samples
      const nextPos = this.playhead + effRate * this.rateRatio;
      if (nextPos < 0) {
        this.playhead = 0;
      } else if (nextPos > maxSampleIdx) {
        this.playhead = maxSampleIdx;
      } else {
        this.playhead = nextPos;
      }
    }

    if (this.active) {
      this.samplesSinceTelemetry += blockSize;
      if (this.samplesSinceTelemetry >= this.telemetryInterval) {
        this.samplesSinceTelemetry = 0;
        this.port.postMessage({
          type: 'pos',
          positionSec: this.playhead / this.bufferSampleRate,
          rate: this.currentRate,
        });
      }
    }

    return true;
  }
}

registerProcessor('dj-scratch-processor', DJScratchProcessor);

