/**
 * DJChanceMix — Automated DSP, Audio Intelligence & Edge-Case Verification Suite
 *
 * Tests real signal processing over synthetic PCM waveforms & transition edge cases:
 * 1. BPM detection & beat-grid accuracy (96 BPM, 120 BPM, 128 BPM)
 * 2. Musical Key & Camelot notation detection (A minor / 8A, C major / 8B)
 * 3. Loudness (BS.1770 LUFS), true-peak detection & clipping-safe gain ceiling
 * 4. Leading/trailing dead silence detection vs quiet ambient passage preservation
 * 5. Multi-band vocal overlap risk & structural sectioning
 * 6. Transition Intelligence across all 6 modes + edge cases (large BPM gap, vocal clash, low-confidence ambient/spoken-word, half-time lock)
 * 7. Crossfade curve energy continuity & AI DJ Flow harmonic playlist sequencing
 */

import assert from 'node:assert/strict';
import { analyzeMonoPcm } from '../src/lib/djchancemix/dsp/analyzePcm';
import { evaluateCamelotCompatibility } from '../src/lib/djchancemix/dsp/keyDetector';
import {
  optimizePlaylistFlow,
  planTransition,
} from '../src/lib/djchancemix/transitionIntelligence';
import { computeCrossfadeGains } from '../src/lib/djchancemix/dualDeckEngine';
import {
  angularVelocityToPlaybackRate,
  computeAngularDelta,
  createInitialVinylPhysicsState,
  evaluateScratchTechniqueFrame,
  stepVinylPhysics,
  VINYL_NOMINAL_RAD_PER_SEC,
} from '../src/lib/djchancemix/scratch/vinylPhysics';
import { buildDiverseStudioMix, toCorsSafeDJAudioUrl } from '../src/lib/djchancemix/audioSourceProvider';
import { compactAudioBufferForScratch } from '../src/lib/djchancemix/scratch/scratchAudioEngine';
import { computeEchoDelaySec, DEFAULT_SCRATCH_SETTINGS, DJTrackSource, TrackAudioAnalysis } from '../src/types/djchancemix';
import {
  MAX_GUEST_SHARED_LISTENS,
  beginSharedPlaylistListen,
  buildGuestSignupRedirectUrl,
  clearGuestSharedSession,
  completeSharedPlaylistListen,
  getActiveSharedPlaylistId,
  getSharedPlaylistPreviewState,
  markSharedPlaylistArrival,
} from '../src/lib/auth/guestPreviewGate';
import {
  recomputeContentReactionCounts,
  recomputeCommentReactionCounts,
  sanitizeCommentForServer,
} from '../src/lib/server/socialStore';

const SR = 22050;

/**
 * Generates a realistic synthetic kick+hi-hat rhythmic drum track at an exact BPM.
 */
function generateDrumTrack(
  bpm: number,
  durationSec: number,
  options?: { leadingSilenceSec?: number; trailingSilenceSec?: number; amplitude?: number }
): Float32Array {
  const totalSamples = Math.floor(durationSec * SR);
  const out = new Float32Array(totalSamples);
  const lead = options?.leadingSilenceSec ?? 0;
  const trail = options?.trailingSilenceSec ?? 0;
  const amp = options?.amplitude ?? 0.72;
  const beatPeriod = 60 / bpm;

  for (let t = lead; t < durationSec - trail; t += beatPeriod) {
    const startIdx = Math.floor(t * SR);
    const beatIdx = Math.round((t - lead) / beatPeriod);
    const isDownbeat = beatIdx % 4 === 0;
    const pulseLen = Math.floor(0.11 * SR);
    for (let j = 0; j < pulseLen && startIdx + j < totalSamples; j++) {
      const env = Math.exp(-j / (0.025 * SR));
      // Kick pitch sweep 140Hz -> 52Hz
      const freq = 52 + 88 * Math.exp(-j / (0.015 * SR));
      const kick = Math.sin((2 * Math.PI * freq * j) / SR) * env * amp * (isDownbeat ? 1.0 : 0.78);
      out[startIdx + j] += kick;
    }
  }
  return out;
}

/**
 * Generates a sustained harmonic triad chord wave (e.g., A minor or C major) for key testing.
 */
function generateChordTrack(freqsHz: number[], durationSec: number, amplitude = 0.22): Float32Array {
  const totalSamples = Math.floor(durationSec * SR);
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SR;
    let sum = 0;
    for (const f of freqsHz) {
      sum += Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * f * 2 * t);
    }
    out[i] = (sum / freqsHz.length) * amplitude;
  }
  return out;
}

function makeMockAnalysis(overrides: Partial<TrackAudioAnalysis>): TrackAudioAnalysis {
  return {
    trackId: 't-base',
    audioUrlHash: 'h-base',
    duration: 210,
    sampleRate: 44100,
    analyzedAt: new Date().toISOString(),
    analysisStatus: 'ready',
    bpm: 100,
    bpmConfidence: 0.9,
    beatOffsetSec: 0.4,
    barDurationSec: 2.4,
    timeSignature: '4/4',
    beatTimestamps: [0.4, 1.0, 1.6, 2.2],
    downbeats: Array.from({ length: 80 }, (_, i) => Math.round((0.4 + i * 2.4) * 100) / 100),
    musicalKey: 'A minor',
    keyRoot: 'A',
    keyMode: 'minor',
    camelotCode: '8A',
    keyConfidence: 0.88,
    chromaVector: new Array(12).fill(0.2),
    integratedLufs: -12,
    truePeakDbfs: -0.5,
    dynamicRangeDb: 7,
    recommendedGainDb: -2,
    leadingSilenceSec: 0.2,
    trailingSilenceSec: 1.0,
    activeStartSec: 0.2,
    activeEndSec: 209,
    extendedPauses: [],
    energyScore: 72,
    energyCurve: new Array(64).fill(0.7),
    vocalActivityCurve: new Array(64).fill(0.2),
    introVocalRisk: 0.15,
    outroVocalRisk: 0.15,
    sections: [],
    suggestedCueInSec: 0.4,
    suggestedMixOutSec: 199.6,
    waveformPeaks: new Array(160).fill(0.6),
    ...overrides,
  };
}

async function runTests() {
  let passed = 0;
  const check = async (label: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`  ✓ ${label}`);
  };

  console.log('\n=== DJChanceMix DSP & Transition Intelligence Test Suite ===\n');

  // 1. BPM Detection Accuracy
  await check('BPM detector accurately measures 96 BPM synthetic groove (±2 BPM)', async () => {
    const pcm = generateDrumTrack(96, 20);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-96', audioUrlHash: 'h1' });
    assert.ok(
      Math.abs(analysis.bpm - 96) <= 2.0,
      `Expected ~96 BPM, got ${analysis.bpm}`
    );
    assert.ok(analysis.bpmConfidence >= 0.45, `Expected confidence >= 0.45, got ${analysis.bpmConfidence}`);
    assert.ok(analysis.downbeats.length >= 4, 'Expected downbeat bar markers');
  });

  await check('BPM detector accurately measures 120 BPM house groove (±2 BPM)', async () => {
    const pcm = generateDrumTrack(120, 20);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-120', audioUrlHash: 'h2' });
    assert.ok(
      Math.abs(analysis.bpm - 120) <= 2.0,
      `Expected ~120 BPM, got ${analysis.bpm}`
    );
  });

  await check('BPM detector accurately measures 128 BPM club beat (±2.5 BPM)', async () => {
    const pcm = generateDrumTrack(128, 20);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-128', audioUrlHash: 'h3' });
    assert.ok(
      Math.abs(analysis.bpm - 128) <= 2.5,
      `Expected ~128 BPM, got ${analysis.bpm}`
    );
  });

  // 2. Musical Key & Camelot Wheel Detection
  await check('Key detector identifies A minor (8A) from A-C-E minor triad harmonics', async () => {
    // A3=220, C4=261.63, E4=329.63, A4=440
    const pcm = generateChordTrack([220, 261.63, 329.63, 440], 10);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-am', audioUrlHash: 'h-am' });
    assert.equal(analysis.camelotCode, '8A', `Expected 8A (A minor), got ${analysis.camelotCode} (${analysis.musicalKey})`);
  });

  await check('Key detector identifies C major (8B) from C-E-G major triad harmonics', async () => {
    // C3=130.81, C4=261.63, E4=329.63, G4=392.00
    const pcm = generateChordTrack([130.81, 261.63, 329.63, 392.0], 10);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-cmaj', audioUrlHash: 'h-cmaj' });
    assert.equal(analysis.camelotCode, '8B', `Expected 8B (C major), got ${analysis.camelotCode} (${analysis.musicalKey})`);
  });

  await check('Camelot compatibility scores exact, relative major/minor, adjacent, and clashes properly', () => {
    assert.equal(evaluateCamelotCompatibility('8A', '8A').score, 100);
    assert.equal(evaluateCamelotCompatibility('8A', '8B').relation, 'relative-major-minor');
    assert.ok(evaluateCamelotCompatibility('8A', '9A').score >= 90);
    assert.equal(evaluateCamelotCompatibility('8A', '2B').relation, 'incompatible');
  });

  // 3. Silence Detection vs Ambient Preservation
  await check('Silence detector trims dead leading (2.5s) and trailing (3.0s) silence accurately', async () => {
    const pcm = generateDrumTrack(105, 18, { leadingSilenceSec: 2.5, trailingSilenceSec: 3.0 });
    const analysis = await analyzeMonoPcm(pcm, SR, {
      trackId: 't-sil',
      audioUrlHash: 'h-sil',
      silenceSensitivity: 'medium',
    });
    assert.ok(analysis.leadingSilenceSec >= 2.0 && analysis.leadingSilenceSec <= 2.9, `Got leading ${analysis.leadingSilenceSec}s`);
    assert.ok(analysis.trailingSilenceSec >= 2.1 && analysis.trailingSilenceSec <= 3.3, `Got trailing ${analysis.trailingSilenceSec}s`);
  });

  await check('Ambient-safe silence detector preserves quiet musical intros (-45 dBFS pad)', async () => {
    // Quiet 220 Hz tonal pad (~0.0056 amp = -45 dBFS) right from 0s
    const pcm = generateChordTrack([220, 330], 10, 0.006);
    const analysis = await analyzeMonoPcm(pcm, SR, {
      trackId: 't-amb',
      audioUrlHash: 'h-amb',
      silenceSensitivity: 'medium',
    });
    assert.ok(
      analysis.leadingSilenceSec < 0.5,
      `Quiet musical ambient intro was mistakenly trimmed (${analysis.leadingSilenceSec}s)`
    );
  });

  // 4. Loudness Normalization & True Peak Headroom
  await check('Loudness normalization enforces -1.0 dBTP true-peak ceiling to prevent digital clipping', async () => {
    // Hot signal peaking near 0 dBFS
    const pcm = generateChordTrack([220, 440], 8, 0.98);
    const analysis = await analyzeMonoPcm(pcm, SR, { trackId: 't-hot', audioUrlHash: 'h-hot', targetLufs: -14 });
    assert.ok(analysis.truePeakDbfs + analysis.recommendedGainDb <= -0.95, 'Gain must never exceed -1.0 dBTP headroom');
  });

  // 5. Transition Intelligence & Edge Cases
  await check('AutoMix selects beat-locked phrase-matched crossfade for compatible 100→102 BPM, 8A→8B instrumental tracks', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 100, camelotCode: '8A', energyScore: 72, outroVocalRisk: 0.12 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 102, camelotCode: '8B', energyScore: 75, introVocalRisk: 0.14 });
    const plan = planTransition({
      fromTrack: { id: 'a', title: 'Track A', artistName: 'Artist A', genre: 'R&B / Neo-Soul', duration: 210 },
      toTrack: { id: 'b', title: 'Track B', artistName: 'Artist B', genre: 'R&B / Neo-Soul', duration: 210 },
      fromAnalysis: a,
      toAnalysis: b,
    });
    assert.equal(plan.beatSyncEnabled, true);
    assert.equal(plan.transitionType, 'phrase-matched-crossfade');
    assert.ok(plan.compatibilityScore >= 88, `Expected >= 88%, got ${plan.compatibilityScore}%`);
    assert.equal(plan.preservePitch, true);
    assert.ok(Math.abs(plan.tempoAdjustmentPercent) <= 8);
  });

  await check('AutoMix refuses forced beat-matching when BPM gap exceeds ±8% limit', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 84 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 128 });
    const plan = planTransition({
      fromTrack: { id: 'a', title: 'Slow Jam', artistName: 'A', genre: 'Slow Jams', duration: 220 },
      toTrack: { id: 'b', title: 'House Anthem', artistName: 'B', genre: 'House-Club', duration: 220 },
      fromAnalysis: a,
      toAnalysis: b,
    });
    assert.equal(plan.beatSyncEnabled, false);
    assert.equal(plan.targetPlaybackRate, 1);
    assert.ok(plan.warnings.length > 0);
  });

  await check('Vocal protection detects outro+intro vocal collision and uses vocal-safe fade', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 100, outroVocalRisk: 0.88 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 100, introVocalRisk: 0.85 });
    const plan = planTransition({
      fromTrack: { id: 'a', title: 'Vocal A', artistName: 'A', genre: 'R&B', duration: 200 },
      toTrack: { id: 'b', title: 'Vocal B', artistName: 'B', genre: 'R&B', duration: 200 },
      fromAnalysis: a,
      toAnalysis: b,
    });
    assert.equal(plan.transitionType, 'vocal-safe-fade');
    assert.ok(plan.transitionDurationSec <= 5, `Expected short vocal-safe blend, got ${plan.transitionDurationSec}s`);
  });

  await check('Ambient / Spoken-word low-confidence tracks automatically disable BeatSync', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 95, bpmConfidence: 0.22 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 96, bpmConfidence: 0.25 });
    const plan = planTransition({
      fromTrack: { id: 'a', title: 'Ambient Prelude', artistName: 'A', genre: 'Ambient', duration: 180 },
      toTrack: { id: 'b', title: 'Spoken Poem', artistName: 'B', genre: 'Spoken Word', duration: 180 },
      fromAnalysis: a,
      toAnalysis: b,
      modeOverride: 'beatsync',
    });
    assert.equal(plan.beatSyncEnabled, false);
  });

  await check('Original Playback mode makes zero crossfade or tempo modifications', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 100 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 104 });
    const plan = planTransition({
      fromTrack: { id: 'a', title: 'A', artistName: 'A', genre: 'Hip Hop', duration: 210 },
      toTrack: { id: 'b', title: 'B', artistName: 'B', genre: 'Hip Hop', duration: 210 },
      fromAnalysis: a,
      toAnalysis: b,
      modeOverride: 'original',
    });
    assert.equal(plan.transitionDurationSec, 0);
    assert.equal(plan.targetPlaybackRate, 1);
    assert.equal(plan.transitionType, 'direct');
  });

  // 6. Crossfade Curve Energy Continuity
  await check('Equal-power crossfade preserves constant power (out² + in² ≈ 1.0) with no dip', () => {
    for (let p = 0; p <= 1; p += 0.1) {
      const { outGain, inGain } = computeCrossfadeGains(p, 'equal-power');
      const power = outGain * outGain + inGain * inGain;
      assert.ok(Math.abs(power - 1.0) < 1e-6, `Power dip/spike at p=${p}: ${power}`);
    }
  });

  // 6b. Every mixing mode must behave distinctly (regression: "all modes do the same thing")
  await check('All 6 mixing modes produce distinct transition plans for the same song pair', () => {
    const a = makeMockAnalysis({ trackId: 'a', bpm: 100, camelotCode: '8A', outroVocalRisk: 0.4 });
    const b = makeMockAnalysis({ trackId: 'b', bpm: 103, camelotCode: '9A', introVocalRisk: 0.4 });
    const modes = ['automix', 'smart-crossfade', 'beatsync', 'harmonic', 'continuous', 'original'] as const;
    const signatures = modes.map((mode) => {
      const p = planTransition({
        fromTrack: { id: 'a', title: 'A', artistName: 'A', genre: 'R&B', duration: 210 },
        toTrack: { id: 'b', title: 'B', artistName: 'B', genre: 'R&B', duration: 210 },
        fromAnalysis: a,
        toAnalysis: b,
        modeOverride: mode,
      });
      return `${p.transitionType}|${p.transitionDurationSec}|${p.beatSyncEnabled}|${p.crossfadeCurve}|${p.eqSweepEnabled}`;
    });
    assert.equal(new Set(signatures).size, modes.length, `Modes collapsed: ${signatures.join(' / ')}`);
  });

  await check('Modes stay distinct even on fallback (unverified) analysis; harmonic never trusts placeholder keys', () => {
    const fb = (id: string) =>
      makeMockAnalysis({
        trackId: id,
        analysisStatus: 'fallback',
        bpm: 100,
        bpmConfidence: 0.28,
        keyConfidence: 0.2,
        camelotCode: '8A',
        introVocalRisk: 0.35,
        outroVocalRisk: 0.35,
        downbeats: [],
      });
    const modes = ['automix', 'smart-crossfade', 'beatsync', 'harmonic', 'continuous'] as const;
    const plans = modes.map((mode) =>
      planTransition({
        fromTrack: { id: 'x', title: 'X', artistName: 'X', genre: 'Hip Hop', duration: 200 },
        toTrack: { id: 'y', title: 'Y', artistName: 'Y', genre: 'Hip Hop', duration: 200 },
        fromAnalysis: fb('x'),
        toAnalysis: fb('y'),
        modeOverride: mode,
      })
    );
    const sigs = plans.map((p) => `${p.transitionType}|${p.transitionDurationSec}|${p.beatSyncEnabled}|${p.crossfadeCurve}`);
    assert.equal(new Set(sigs).size, modes.length, `Fallback modes collapsed: ${sigs.join(' / ')}`);
    const harmonic = plans[3];
    assert.equal(harmonic.harmonicRelation, 'unknown');
    assert.notEqual(harmonic.transitionType, 'harmonic-blend');
    assert.equal(plans[2].beatSyncEnabled, true, 'BeatSync mode should lock tempo with metadata-assisted confidence');
    assert.ok(plans[4].transitionDurationSec < 1, 'Continuous Play should splice with a sub-second micro-fade');
  });

  // 7. AI DJ Flow Playlist Sequencing
  await check('AI DJ Flow sequences playlist to place harmonically & tempo compatible tracks consecutively', () => {
    const tracks: DJTrackSource[] = [
      { id: 't1', title: 'Start 96 8A', artistName: 'A', coverUrl: '', audioUrl: '', duration: 200, genre: 'Hip Hop', sourceType: 'catalog' },
      { id: 't2', title: 'Clash 132 2B', artistName: 'B', coverUrl: '', audioUrl: '', duration: 200, genre: 'House', sourceType: 'catalog' },
      { id: 't3', title: 'Match 98 8B', artistName: 'C', coverUrl: '', audioUrl: '', duration: 200, genre: 'Hip Hop', sourceType: 'catalog' },
      { id: 't4', title: 'Step 104 9B', artistName: 'D', coverUrl: '', audioUrl: '', duration: 200, genre: 'R&B', sourceType: 'catalog' },
    ];
    const analyses: Record<string, TrackAudioAnalysis> = {
      t1: makeMockAnalysis({ trackId: 't1', bpm: 96, camelotCode: '8A', energyScore: 68 }),
      t2: makeMockAnalysis({ trackId: 't2', bpm: 132, camelotCode: '2B', energyScore: 92 }),
      t3: makeMockAnalysis({ trackId: 't3', bpm: 98, camelotCode: '8B', energyScore: 71 }),
      t4: makeMockAnalysis({ trackId: 't4', bpm: 104, camelotCode: '9B', energyScore: 74 }),
    };
    const { orderedTracks, avgCompatibility } = optimizePlaylistFlow(tracks, analyses, undefined, 't1');
    assert.equal(orderedTracks[0].id, 't1');
    assert.equal(orderedTracks[1].id, 't3', `Expected t3 (98 BPM 8B) right after t1, got ${orderedTracks[1].id}`);
    assert.equal(orderedTracks[2].id, 't4', `Expected t4 (104 BPM 9B) third, got ${orderedTracks[2].id}`);
    assert.ok(avgCompatibility >= 70);
  });

  // 8. Touchscreen Vinyl Scratching Physics & Real-Audio Techniques
  await check('Touchscreen polar math: clockwise advances audio (+), counterclockwise reverses (-), unwraps ±π', () => {
    const cw = computeAngularDelta(Math.PI - 0.1, -Math.PI + 0.15);
    assert.ok(cw > 0 && Math.abs(cw - 0.25) < 1e-6, `Expected clockwise +0.25 rad, got ${cw}`);
    const ccw = computeAngularDelta(-Math.PI + 0.1, Math.PI - 0.15);
    assert.ok(ccw < 0 && Math.abs(ccw + 0.25) < 1e-6, `Expected counterclockwise -0.25 rad, got ${ccw}`);

    const fwdRate = angularVelocityToPlaybackRate(VINYL_NOMINAL_RAD_PER_SEC * 1.5, 1.0);
    const revRate = angularVelocityToPlaybackRate(-VINYL_NOMINAL_RAD_PER_SEC * 2.0, 1.0);
    assert.ok(fwdRate > 1.4 && fwdRate < 1.6, `Expected +1.5x forward rate, got ${fwdRate}`);
    assert.ok(revRate < -1.9 && revRate > -2.1, `Expected -2.0x reverse rate, got ${revRate}`);
  });

  await check('Vinyl Physics: Vinyl Brake slows smoothly to 0 and Inertia release recovers to 1.0x', () => {
    const brakeState = createInitialVinylPhysicsState();
    brakeState.velocity = 1.0;
    brakeState.braking = { active: true, startVelocity: 1.0, elapsedMs: 0, durationMs: 500 };
    let midVel = 1.0;
    let finalStopped = false;
    for (let i = 0; i < 40; i++) {
      const res = stepVinylPhysics(brakeState, 0.02, DEFAULT_SCRATCH_SETTINGS, 1.0, true);
      if (i === 10) midVel = res.velocity;
      if (res.stopped) {
        finalStopped = true;
        break;
      }
    }
    assert.ok(midVel > 0.1 && midVel < 0.85, `Expected smooth brake slowdown, got midVel=${midVel}`);
    assert.equal(finalStopped, true, 'Vinyl Brake must reach a full stop');

    const coastState = createInitialVinylPhysicsState();
    coastState.velocity = -2.5;
    let settled = false;
    for (let i = 0; i < 80; i++) {
      const res = stepVinylPhysics(coastState, 0.025, DEFAULT_SCRATCH_SETTINGS, 1.0, true);
      if (res.settledToNormalPlayback) {
        settled = true;
        break;
      }
    }
    assert.equal(settled, true, 'Vinyl inertia coast should smoothly recover to normal 1.0x playback');
  });

  await check('All DJ Scratch Techniques loop continuously until released & generate authentic bidirectional velocities/cuts', () => {
    const techs = [
      'baby',
      'forward',
      'backward',
      'chirp',
      'transform',
      'flare',
      'drag',
      'backspin-short',
      'backspin-long',
    ] as const;
    for (const tech of techs) {
      let sawReverse = false;
      let sawForward = false;
      let sawGateCut = false;
      // Continuous latch mode (default): MUST keep performing past 6.0s without stopping!
      for (let t = 0.02; t <= 6.0; t += 0.04) {
        const f = evaluateScratchTechniqueFrame(tech, t, 1.0, true);
        assert.equal(f.done, false, `Technique ${tech} must continue performing continuously at t=${t.toFixed(2)}s until released`);
        if (f.velocity < -0.2) sawReverse = true;
        if (f.velocity > 0.2) sawForward = true;
        if (f.faderGate < 0.5) sawGateCut = true;
      }
      assert.equal(sawReverse, true, `Technique ${tech} must include genuine reverse audio motion`);
      if (!tech.startsWith('backspin')) {
        assert.equal(sawForward, true, `Technique ${tech} must include genuine forward audio motion`);
      }
      if (tech === 'chirp' || tech === 'transform' || tech === 'flare' || tech === 'forward' || tech === 'backward') {
        assert.equal(sawGateCut, true, `Technique ${tech} must apply fader-gate cuts`);
      }
    }
  });

  await check('Studio Mix builder interleaves across artists (never 18 Michael Jackson tracks in a row)', () => {
    const skewed: DJTrackSource[] = [
      ...Array.from({ length: 19 }, (_, i) => ({
        id: `mj-${i}`,
        title: `MJ Track ${i}`,
        artistName: 'Michael Jackson',
        coverUrl: '',
        audioUrl: '',
        duration: 210,
        genre: 'Pop',
        sourceType: 'catalog' as const,
      })),
      { id: 'jj-1', title: 'Got Til Its Gone', artistName: 'Janet Jackson', coverUrl: '', audioUrl: '', duration: 210, genre: 'R&B', sourceType: 'catalog' },
      { id: 'lv-1', title: 'Never Too Much', artistName: 'Luther Vandross', coverUrl: '', audioUrl: '', duration: 210, genre: 'Soul', sourceType: 'catalog' },
      { id: 'av-1', title: 'Separated', artistName: 'Avant', coverUrl: '', audioUrl: '', duration: 210, genre: 'R&B', sourceType: 'catalog' },
      { id: 'ct-1', title: 'I Wish', artistName: 'Carl Thomas', coverUrl: '', audioUrl: '', duration: 210, genre: 'R&B', sourceType: 'catalog' },
    ];
    const diverse = buildDiverseStudioMix(skewed, 20);
    const firstFiveArtists = new Set(diverse.slice(0, 5).map((t) => t.artistName));
    assert.ok(firstFiveArtists.size >= 4, `Expected multi-artist diversity in first 5 tracks, got ${Array.from(firstFiveArtists).join(', ')}`);
  });

  await check('CORS-safe DJ audio proxy wraps Firebase Storage & cross-origin CDN URLs while keeping local/blob direct', () => {
    const fb = 'https://firebasestorage.googleapis.com/v0/b/spadesworks8.firebasestorage.app/o/media%2Ftest.mp3?alt=media&token=abc';
    const proxied = toCorsSafeDJAudioUrl(fb);
    assert.ok(proxied.startsWith('/api/djchancemix/stream?url='), `Expected same-origin stream proxy, got ${proxied}`);
    assert.equal(toCorsSafeDJAudioUrl('/audio/uploads/test.mp3'), '/audio/uploads/test.mp3');
    assert.equal(toCorsSafeDJAudioUrl('blob:https://chancetekone.us/123'), 'blob:https://chancetekone.us/123');
  });

  await check('Per-deck beat-synced Echo computes exact tempo-locked delay spacing across 1/8..1/1 divisions', () => {
    // At 120 BPM, 1 beat = 0.500s -> 1/8=63ms, 1/4=125ms, 1/2=250ms, 3/4=375ms, 1/1=500ms
    assert.equal(computeEchoDelaySec(120, '1/8'), 0.063);
    assert.equal(computeEchoDelaySec(120, '1/4'), 0.125);
    assert.equal(computeEchoDelaySec(120, '1/2'), 0.25);
    assert.equal(computeEchoDelaySec(120, '3/4'), 0.375);
    assert.equal(computeEchoDelaySec(120, '1/1'), 0.5);
    // Clamps safely for extreme BPMs
    assert.ok(computeEchoDelaySec(30, '1/1') <= 1.9 && computeEchoDelaySec(30, '1/1') >= 0.06);
  });

  await check('Mobile-safe compact 16-bit scratch PCM cuts RAM by >85% while preserving waveform amplitude', () => {
    const srcRate = 48000;
    const durSec = 4;
    const ch0 = new Float32Array(srcRate * durSec);
    const ch1 = new Float32Array(srcRate * durSec);
    for (let i = 0; i < ch0.length; i++) {
      const s = Math.sin((2 * Math.PI * 440 * i) / srcRate) * 0.8;
      ch0[i] = s;
      ch1[i] = s;
    }
    const mockBuf = {
      sampleRate: srcRate,
      duration: durSec,
      length: ch0.length,
      numberOfChannels: 2,
      getChannelData: (c: number) => (c === 0 ? ch0 : ch1),
    } as unknown as AudioBuffer;

    const rawBytes = ch0.byteLength + ch1.byteLength;
    const compact = compactAudioBufferForScratch(mockBuf, { targetSampleRate: 22050, mono: true });
    assert.equal(compact.right, null, 'Mobile mono compact buffer must omit duplicate right channel');
    assert.ok(compact.left.byteLength < rawBytes * 0.14, `Expected >85% RAM reduction, got ${compact.left.byteLength} vs ${rawBytes}`);
    let peak = 0;
    for (let i = 0; i < compact.left.length; i++) {
      peak = Math.max(peak, Math.abs(compact.left[i]) / 32768);
    }
    assert.ok(peak > 0.75 && peak <= 0.85, `Expected preserved ~0.8 amplitude, got ${peak}`);
  });

  await check('Shared Playlist Guest 2-Listen Gate allows 2 full listens + DJChanceMix continuity, then blocks listen #3 until account creation', () => {
    const createMemoryStorage = () => {
      const store = new Map<string, string>();
      return {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      };
    };

    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
      location: { search: '?shared=1', pathname: '/playlists/pl-shared-1' },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      markSharedPlaylistArrival('pl-shared-1', 'Friday Night R&B');
      assert.equal(getActiveSharedPlaylistId(), 'pl-shared-1');
      assert.equal(getSharedPlaylistPreviewState('pl-shared-1').listensRemaining, MAX_GUEST_SHARED_LISTENS);
      assert.equal(getSharedPlaylistPreviewState('pl-shared-1').limitReached, false);

      // Listen #1 starts
      const l1 = beginSharedPlaylistListen('pl-shared-1', 'Friday Night R&B');
      assert.equal(l1.allowed, true);
      assert.equal(l1.consumedNewListen, true);
      assert.equal(l1.listensUsed, 1);
      assert.equal(l1.listensRemaining, 1);

      // Switching from /playlists/[id] into DJChanceMix mid-listen continues Listen #1 without burning Listen #2!
      const l1Continue = beginSharedPlaylistListen('pl-shared-1', 'Friday Night R&B');
      assert.equal(l1Continue.allowed, true);
      assert.equal(l1Continue.consumedNewListen, false);
      assert.equal(l1Continue.listensUsed, 1);

      // Listen #1 finishes
      const afterL1 = completeSharedPlaylistListen('pl-shared-1');
      assert.equal(afterL1.inProgressListen, false);
      assert.equal(afterL1.listensUsed, 1);
      assert.equal(afterL1.limitReached, false);

      // Listen #2 starts & remains allowed until it completes
      const l2 = beginSharedPlaylistListen('pl-shared-1', 'Friday Night R&B');
      assert.equal(l2.allowed, true);
      assert.equal(l2.consumedNewListen, true);
      assert.equal(l2.listensUsed, 2);
      assert.equal(l2.listensRemaining, 0);
      assert.equal(getSharedPlaylistPreviewState('pl-shared-1').limitReached, false);

      // Listen #2 finishes -> account creation gate activates
      const afterL2 = completeSharedPlaylistListen('pl-shared-1');
      assert.equal(afterL2.limitReached, true);

      // 3rd listen attempt MUST be blocked
      const l3 = beginSharedPlaylistListen('pl-shared-1', 'Friday Night R&B');
      assert.equal(l3.allowed, false);
      assert.equal(l3.limitReached, true);

      // Signup redirect preserves shared playlist & DJChanceMix return destination
      assert.equal(
        buildGuestSignupRedirectUrl(undefined, 'pl-shared-1', 'djchancemix'),
        '/signup?from=shared&playlist=pl-shared-1&returnTo=djchancemix'
      );

      // Creating an account clears all guest preview gates cleanly
      clearGuestSharedSession();
      (globalThis as any).window.location = { search: '', pathname: '/djchancemix' };
      assert.equal(getActiveSharedPlaylistId(), null);
      assert.equal(getSharedPlaylistPreviewState('pl-shared-1').limitReached, false);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWindow;
      }
    }
  });

  await check('Global Social Store accurately aggregates all 8 content emojis & 9 comment emojis across signed-in members and guest visitors', () => {
    const counts = recomputeContentReactionCounts({
      'usr-chancellor': { fire: true, clap: true, hundred: true },
      'visitor_abc123': { fire: true, thumbs_up_dark: true, thumbs_up: true },
      'usr-maya': { heart: true, thumbs_down: true, thumbs_down_dark: true, hundred: true },
    });
    assert.equal(counts.fire, 2);
    assert.equal(counts.heart, 1);
    assert.equal(counts.thumbs_up, 1);
    assert.equal(counts.thumbs_down, 1);
    assert.equal(counts.thumbs_up_dark, 1);
    assert.equal(counts.thumbs_down_dark, 1);
    assert.equal(counts.clap, 1);
    assert.equal(counts.hundred, 2);

    const commentAgg = recomputeCommentReactionCounts({
      'usr-chancellor': ['fire', 'hundred', 'clap_dark'],
      'usr-maya': ['fire', 'heart', 'thumbs_up_dark'],
    });
    assert.equal(commentAgg.reactions.fire, 2);
    assert.equal(commentAgg.reactions.heart, 1);
    assert.equal(commentAgg.reactions.thumbs_up_dark, 1);
    assert.equal(commentAgg.reactions.clap_dark, 1);
    assert.equal(commentAgg.reactions.hundred, 1);
    assert.equal(commentAgg.likeCount, 4);

    const sanitized = sanitizeCommentForServer({
      id: 'comm_live_1',
      contentId: 'pl-friday',
      contentType: 'playlist',
      text: '  Fire mix on Deck A!  ',
      userId: 'usr-chancellor',
      userName: 'Chancellor',
      userReactions: { 'usr-maya': ['fire', 'fire', 'hundred'] },
    });
    assert.ok(sanitized);
    assert.equal(sanitized?.text, 'Fire mix on Deck A!');
    assert.equal(sanitized?.reactions?.fire, 1);
    assert.equal(sanitized?.reactions?.hundred, 1);
    assert.equal(sanitizeCommentForServer({ id: 'comm-seed-1', contentId: 'x', text: 'fake', userId: 'usr-demo' }), null);
  });

  console.log(`\nALL ${passed} DJChanceMix DSP & Transition Intelligence Tests PASSED!\n`);
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});

