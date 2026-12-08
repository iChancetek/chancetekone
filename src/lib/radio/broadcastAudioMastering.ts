/**
 * ChanceTEK One AI Internet Radio — Server-Side FM Broadcast Vocal Loudness Mastering
 *
 * OpenAI TTS (especially rich baritone voices like `cedar` / `onyx`) outputs natural unmastered
 * speech around -22 to -26 LUFS, whereas commercial Neo Soul & R&B records sit around -8 to -10 LUFS.
 *
 * This zero-dependency DSP processor masters standard 16-bit PCM RIFF WAV buffers directly on the
 * server (<3ms) before delivery to ANY device (iOS Safari, iPhone Lock Screen, Android PWA, Desktop,
 * CarPlay, Bluetooth) so DJ Chancellor ALWAYS sounds loud, warm, crisp, and broadcast-balanced
 * without depending on browser AudioContext or OfflineAudioContext support!
 *
 * Chain:
 *   1. 85 Hz 2nd-order Butterworth high-pass (clears low-end mud on phone/laptop speakers)
 *   2. +3.8 dB @ 2.8 kHz vocal presence peaking EQ (clear speech intelligibility)
 *   3. +1.8 dB @ 5.2 kHz gentle air brilliance shelf
 *   4. Active-speech RMS loudness normalization to -9.0 dBFS RMS (target RMS = 0.355)
 *   5. Musical two-stage dynamic leveling + soft-knee broadcast limiter (ceiling = -0.35 dBFS)
 */

interface ParsedWav {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
}

function parsePcmWavHeader(buf: Buffer): ParsedWav | null {
  if (!buf || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let foundFmt = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      foundFmt = true;
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      // Some streaming WAV encoders write 0xFFFFFFFF or 0 for unknown length; clamp to actual buffer
      const remaining = Math.max(0, buf.length - bodyStart);
      dataSize = chunkSize > 0 && chunkSize <= remaining ? chunkSize : remaining;
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    if (paddedSize <= 0 && chunkId !== 'data') break;
    offset = bodyStart + paddedSize;
  }

  if (!foundFmt || dataOffset < 0 || dataSize < 32) return null;
  if (audioFormat !== 1 || bitsPerSample !== 16 || numChannels < 1 || numChannels > 2) return null;
  return { sampleRate, numChannels, bitsPerSample, dataOffset, dataSize };
}

function createBiquadHighPass(sampleRate: number, freqHz: number, q = 0.707) {
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW0) / 2) / a0,
    b1: -(1 + cosW0) / a0,
    b2: ((1 + cosW0) / 2) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function createBiquadPeaking(sampleRate: number, freqHz: number, gainDb: number, q = 0.95) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW0) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

function applyBiquadInPlace(
  samples: Float32Array,
  c: { b0: number; b1: number; b2: number; a1: number; a2: number }
): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    samples[i] = y0;
  }
}

/**
 * Shared PCM Float32 broadcast vocal mastering algorithm (used server-side & client-side).
 * Normalizes active speech RMS straight to FM broadcast loudness (-9.0 dBFS RMS) with
 * warm presence EQ, gentle vocal compression, and smooth soft-knee peak limiting.
 */
export function masterBroadcastFloatSamples(samples: Float32Array, sampleRate: number): Float32Array {
  if (!samples || samples.length < 64) return samples;

  // 1. Broadcast vocal EQ (clear low-end rumble + cut cleanly through speakers/headphones)
  applyBiquadInPlace(samples, createBiquadHighPass(sampleRate, 85, 0.707));
  if (sampleRate >= 16000) {
    applyBiquadInPlace(samples, createBiquadPeaking(sampleRate, 2800, 3.8, 0.9));
    applyBiquadInPlace(samples, createBiquadPeaking(sampleRate, 5200, 1.8, 0.8));
  }

  // 2. Measure active-speech RMS (ignoring quiet pauses so speech loudness is accurate)
  let activeSqSum = 0;
  let activeCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > 0.008) {
      activeSqSum += samples[i] * samples[i];
      activeCount++;
    }
  }
  if (activeCount < 32) return samples;

  const currentRms = Math.sqrt(activeSqSum / activeCount);
  if (!Number.isFinite(currentRms) || currentRms < 0.0005) return samples;

  // Target pre-compression speech RMS (~0.32 -> final perceived loudness ~ -9 dBFS RMS)
  const preGain = Math.min(8.5, Math.max(1.2, 0.34 / currentRms));

  // 3. Smooth broadcast envelope compressor + makeup gain + musical soft-knee limiter
  const attackCoeff = Math.exp(-1 / (sampleRate * 0.005));
  const releaseCoeff = Math.exp(-1 / (sampleRate * 0.085));
  const threshold = 0.42;
  const ratio = 3.2;
  const postMakeup = 1.48;
  const kneeStart = 0.74;
  const ceiling = 0.96;

  let env = 0;
  for (let i = 0; i < samples.length; i++) {
    const driven = samples[i] * preGain;
    const absIn = Math.abs(driven);
    const coeff = absIn > env ? attackCoeff : releaseCoeff;
    env = coeff * env + (1 - coeff) * absIn;

    let compGain = 1.0;
    if (env > threshold) {
      const targetEnv = threshold + (env - threshold) / ratio;
      compGain = targetEnv / env;
    }

    let y = driven * compGain * postMakeup;

    // Smooth hyperbolic-tangent soft limiter above kneeStart -> never harsh digital clipping!
    const absY = Math.abs(y);
    if (absY > kneeStart) {
      const sign = y < 0 ? -1 : 1;
      const head = ceiling - kneeStart;
      const excess = (absY - kneeStart) / head;
      y = sign * (kneeStart + head * Math.tanh(excess));
    }

    samples[i] = Math.max(-ceiling, Math.min(ceiling, y));
  }

  return samples;
}

function encodeMonoPcmWavBuffer(samples: Float32Array, sampleRate: number): Buffer {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const out = Buffer.allocUnsafe(44 + dataBytes);

  out.write('RIFF', 0, 4, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 4, 'ascii');
  out.write('fmt ', 12, 4, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // Mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 4, 'ascii');
  out.writeUInt32LE(dataBytes, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-0.96, Math.min(0.96, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    out.writeInt16LE(int16, offset);
    offset += 2;
  }

  return out;
}

/**
 * Takes a raw 16-bit PCM WAV buffer from OpenAI TTS / gpt-audio and returns a
 * broadcast-loud, crystal-clear mastered mono 16-bit PCM WAV buffer.
 * If the buffer isn't a valid 16-bit PCM WAV, returns it untouched safely.
 */
export function masterBroadcastWavBuffer(rawWav: Buffer): Buffer {
  try {
    const parsed = parsePcmWavHeader(rawWav);
    if (!parsed) return rawWav;

    const bytesPerFrame = parsed.numChannels * 2;
    const numFrames = Math.floor(parsed.dataSize / bytesPerFrame);
    if (numFrames < 64) return rawWav;

    const mono = new Float32Array(numFrames);
    let offset = parsed.dataOffset;

    if (parsed.numChannels === 1) {
      for (let i = 0; i < numFrames; i++) {
        mono[i] = rawWav.readInt16LE(offset) / 32768;
        offset += 2;
      }
    } else {
      for (let i = 0; i < numFrames; i++) {
        const l = rawWav.readInt16LE(offset) / 32768;
        const r = rawWav.readInt16LE(offset + 2) / 32768;
        mono[i] = (l + r) * 0.5;
        offset += 4;
      }
    }

    masterBroadcastFloatSamples(mono, parsed.sampleRate);
    return encodeMonoPcmWavBuffer(mono, parsed.sampleRate);
  } catch {
    return rawWav;
  }
}

/**
 * Diagnostic helper (used in unit tests) to measure active-speech RMS & peak in dBFS.
 */
export function measureWavLoudness(wav: Buffer): { activeRmsDbfs: number; peakDbfs: number } | null {
  const parsed = parsePcmWavHeader(wav);
  if (!parsed) return null;
  const bytesPerFrame = parsed.numChannels * 2;
  const numFrames = Math.floor(parsed.dataSize / bytesPerFrame);
  let activeSq = 0;
  let activeCount = 0;
  let peak = 0;
  let offset = parsed.dataOffset;
  for (let i = 0; i < numFrames; i++) {
    const s = Math.abs(wav.readInt16LE(offset) / 32768);
    if (s > peak) peak = s;
    if (s > 0.008) {
      activeSq += s * s;
      activeCount++;
    }
    offset += bytesPerFrame;
  }
  const rms = activeCount > 0 ? Math.sqrt(activeSq / activeCount) : 0.00001;
  return {
    activeRmsDbfs: Number((20 * Math.log10(Math.max(rms, 1e-6))).toFixed(2)),
    peakDbfs: Number((20 * Math.log10(Math.max(peak, 1e-6))).toFixed(2)),
  };
}

