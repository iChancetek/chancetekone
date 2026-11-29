'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  GraduationCap,
  Play,
  RotateCcw,
  CheckCircle2,
  Sparkles,
  Award,
  Activity,
  X,
  Volume2,
} from 'lucide-react';
import { DeckId, ScratchTechniqueId } from '@/types/djchancemix';
import {
  getSharedDJMixerEngine,
  LiveScratchTelemetry,
} from '@/lib/djchancemix/dualDeckEngine';

interface ScratchLesson {
  id: string;
  title: string;
  technique: ScratchTechniqueId;
  level: 'Beginner' | 'Intermediate' | 'Pro';
  goalCount: number;
  summary: string;
  steps: string[];
  targetRule: 'baby-reversals' | 'forward-backward' | 'chirp' | 'transform' | 'flare' | 'backspin';
}

const SCRATCH_LESSONS: ScratchLesson[] = [
  {
    id: 'baby-101',
    title: 'Baby Scratch 101',
    technique: 'baby',
    level: 'Beginner',
    goalCount: 6,
    summary: 'Master the foundation of turntablism: rhythmic clockwise & counterclockwise vinyl push-pulls with an open crossfader.',
    steps: [
      'Place one finger firmly on Deck A or Deck B vinyl.',
      'Push clockwise (forward) on Beat 1, then pull counterclockwise (back) on Beat 2.',
      'Keep your rhythm steady for 6 clean directional reversals!',
    ],
    targetRule: 'baby-reversals',
  },
  {
    id: 'fwd-bwd',
    title: 'Forward & Backward Scratch',
    technique: 'forward',
    level: 'Beginner',
    goalCount: 5,
    summary: 'Control directional accents cleanly by combining expressive forward pushes and crisp reverse pulls.',
    steps: [
      'Drag forward briskly (> +1.2x speed) to accent the snare or vocal stab.',
      'Snap backward (< -1.2x speed) cleanly to return to the start of the sound.',
      'Hit 5 crisp high-velocity directional strokes!',
    ],
    targetRule: 'forward-backward',
  },
  {
    id: 'chirp',
    title: 'Chirp Scratch',
    technique: 'chirp',
    level: 'Intermediate',
    goalCount: 4,
    summary: 'Create the iconic bird-like "chirp" articulation by cutting the fader right at the apex of a fast forward-to-reverse turnaround.',
    steps: [
      'Push forward fast while tapping the Fader Cut (CUT) button right as you reverse direction.',
      'Release CUT as you pull backward to snap the reverse chirp.',
      'Complete 4 chirp cycles (or tap Watch & Hear Demo first!).',
    ],
    targetRule: 'chirp',
  },
  {
    id: 'transform',
    title: 'Transform Scratch',
    technique: 'transform',
    level: 'Pro',
    goalCount: 6,
    summary: 'Slice a continuous vinyl push or pull into robotic staccato rhythmic notes using rapid fader-gate taps.',
    steps: [
      'Drag the vinyl steadily forward or backward with one finger.',
      'Tap the CUT / Fader Gate button rapidly (2–3 times per stroke) to chop the audio.',
      'Land 6 rhythmic fader-chop cuts while the vinyl is moving!',
    ],
    targetRule: 'transform',
  },
  {
    id: 'flare',
    title: 'Flare Scratch',
    technique: 'flare',
    level: 'Pro',
    goalCount: 4,
    summary: 'Start with the fader OPEN and slice mid-stroke with razor-fast clicks, turning 1 motion into 2 distinct DJ notes.',
    steps: [
      'Start scratching forward with the fader OPEN.',
      'Quickly click & release CUT mid-stroke, then click again during the reverse pull.',
      'Score 4 mid-stroke flare cuts!',
    ],
    targetRule: 'flare',
  },
  {
    id: 'backspin',
    title: 'Backspin Techniques',
    technique: 'backspin-long',
    level: 'Beginner',
    goalCount: 3,
    summary: 'Whip the platter rapidly counterclockwise to rewind the groove dramatically and drop smoothly back into the beat.',
    steps: [
      'Touch the outer edge of the vinyl platter.',
      'Flick fast counterclockwise (< -3.2x velocity) and lift your finger cleanly!',
      'Nail 3 high-speed manual backspins!',
    ],
    targetRule: 'backspin',
  },
];

interface ScratchTrainerPanelProps {
  activeDeck: DeckId;
  bpm: number;
  hasLoadedTrack: boolean;
  onDemoTechnique: (deckId: DeckId, tech: ScratchTechniqueId) => void;
  onClose: () => void;
}

export const ScratchTrainerPanel: React.FC<ScratchTrainerPanelProps> = ({
  activeDeck,
  bpm,
  hasLoadedTrack,
  onDemoTechnique,
  onClose,
}) => {
  const [selectedId, setSelectedId] = useState<string>(SCRATCH_LESSONS[0].id);
  const [practiceActive, setPracticeActive] = useState(true);
  const [hits, setHits] = useState(0);
  const [score, setScore] = useState(0);
  const [feedback, setFeedback] = useState<string>('Touch the vinyl platter on Deck A or B to practice!');
  const [beatStep, setBeatStep] = useState(0);

  const lesson = SCRATCH_LESSONS.find((l) => l.id === selectedId) || SCRATCH_LESSONS[0];
  const lastDirRef = useRef<'forward' | 'backward' | 'stopped'>('stopped');
  const lastGateRef = useRef<boolean>(true);
  const lastHitMsRef = useRef<number>(0);
  const hitIntervalsRef = useRef<number[]>([]);

  // Visual BPM beat guide synced to current track tempo
  useEffect(() => {
    if (!practiceActive) return;
    const clampedBpm = Math.max(70, Math.min(160, bpm || 100));
    const beatMs = Math.round((60 / clampedBpm) * 1000);
    const id = setInterval(() => {
      setBeatStep((prev) => (prev + 1) % 4);
    }, beatMs);
    return () => clearInterval(id);
  }, [practiceActive, bpm]);

  // Reset metrics when switching lessons
  useEffect(() => {
    setHits(0);
    setScore(0);
    hitIntervalsRef.current = [];
    lastDirRef.current = 'stopped';
    lastGateRef.current = true;
    setFeedback(`Ready for ${lesson.title} — touch Deck ${activeDeck} vinyl to begin!`);
  }, [selectedId, lesson.title, activeDeck]);

  // Hook into real-time platter telemetry to score actual finger scratching & timing!
  useEffect(() => {
    if (!practiceActive) return;
    const engine = getSharedDJMixerEngine();
    const expectedBeatMs = (60 / Math.max(70, Math.min(160, bpm || 100))) * 1000;

    const recordHit = (msg: string, now: number) => {
      if (now - lastHitMsRef.current < 160) return;
      if (lastHitMsRef.current > 0) {
        const delta = now - lastHitMsRef.current;
        hitIntervalsRef.current = [...hitIntervalsRef.current.slice(-6), delta];
      }
      lastHitMsRef.current = now;

      // Timing accuracy vs beat grid (half-beat or full-beat subdivisions)
      const intervals = hitIntervalsRef.current;
      let timingPct = 92;
      if (intervals.length > 0) {
        const halfBeat = expectedBeatMs * 0.5;
        const avgErr =
          intervals.reduce((acc, dt) => {
            const nearest = Math.max(halfBeat, Math.round(dt / halfBeat) * halfBeat);
            return acc + Math.min(1, Math.abs(dt - nearest) / halfBeat);
          }, 0) / intervals.length;
        timingPct = Math.round(Math.max(58, Math.min(100, (1 - avgErr * 0.65) * 100)));
      }

      setHits((prev) => prev + 1);
      setScore(timingPct);
      setFeedback(msg);
    };

    const unsub = engine.subscribeScratchTelemetry((t: LiveScratchTelemetry) => {
      const now = t.timestampMs;
      const prevDir = lastDirRef.current;
      const prevGate = lastGateRef.current;

      if (t.direction !== 'stopped') {
        lastDirRef.current = t.direction;
      }
      lastGateRef.current = t.faderGateOpen;

      if (!t.isScratchActive && !t.isTouching) return;

      switch (lesson.targetRule) {
        case 'baby-reversals':
          if (
            t.isTouching &&
            prevDir !== 'stopped' &&
            t.direction !== 'stopped' &&
            t.direction !== prevDir &&
            Math.abs(t.velocity) > 0.35
          ) {
            recordHit(
              t.direction === 'forward' ? 'LOCKED IN! Clean forward push ↻' : 'SMOOTH! Clean reverse pull ↺',
              now
            );
          }
          break;

        case 'forward-backward':
          if (
            t.isTouching &&
            prevDir !== t.direction &&
            Math.abs(t.velocity) >= 1.15
          ) {
            recordHit(
              t.direction === 'forward'
                ? `CRISP FORWARD CUT (+${t.velocity.toFixed(1)}x)`
                : `SHARP REVERSE PULL (${t.velocity.toFixed(1)}x)`,
              now
            );
          }
          break;

        case 'chirp':
          if (
            (prevGate !== t.faderGateOpen && Math.abs(t.velocity) > 0.5) ||
            (t.isTouching && prevDir === 'forward' && t.direction === 'backward' && Math.abs(t.velocity) > 1.4)
          ) {
            recordHit('CRISP CHIRP ARTICULATION! ✦', now);
          }
          break;

        case 'transform':
        case 'flare':
          if (prevGate !== t.faderGateOpen && Math.abs(t.velocity) > 0.2) {
            recordHit(
              lesson.targetRule === 'transform'
                ? 'TIGHT TRANSFORM FADER CHOP!'
                : 'RAZOR FLARE MID-STROKE CLICK!',
              now
            );
          }
          break;

        case 'backspin':
          if (t.velocity <= -3.0) {
            recordHit(`MASSIVE BACKSPIN (${t.velocity.toFixed(1)}x)! ↺↺`, now);
          }
          break;
      }
    });

    return () => unsub();
  }, [practiceActive, lesson, bpm]);

  const completed = hits >= lesson.goalCount;
  const pct = Math.min(100, Math.round((hits / lesson.goalCount) * 100));

  return (
    <section className="rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-[#16102b] via-[#0c0a18] to-[#08131f] border border-brand-gold/40 shadow-2xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-brand-gold/15 border border-brand-gold/45 flex items-center justify-center text-brand-gold">
            <GraduationCap className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              <span>DJChanceMix Scratch Trainer</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-[10px] font-mono">
                Interactive Live Coach
              </span>
            </h3>
            <p className="text-xs text-neutral-400">
              Practice on Deck A or Deck B with any authorized track — live motion &amp; beat-timing feedback.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-2 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-neutral-300 hover:text-white cursor-pointer"
          aria-label="Close Scratch Trainer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 6 Interactive Lesson Tabs */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {SCRATCH_LESSONS.map((l) => {
          const isSel = l.id === selectedId;
          return (
            <button
              key={l.id}
              type="button"
              onClick={() => setSelectedId(l.id)}
              className={`p-2.5 rounded-2xl border text-left transition-all cursor-pointer ${
                isSel
                  ? 'bg-brand-gold/15 border-brand-gold text-white shadow-[0_0_16px_rgba(245,195,68,0.18)]'
                  : 'bg-white/[0.03] hover:bg-white/[0.08] border-white/10 text-neutral-300'
              }`}
            >
              <span className="text-[9px] font-mono uppercase tracking-wider text-brand-gold block">
                {l.level}
              </span>
              <span className="text-xs font-extrabold block truncate mt-0.5">{l.title}</span>
            </button>
          );
        })}
      </div>

      {/* Active Lesson Guide + Real-Time Timing Feedback */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 p-4 rounded-2xl bg-black/35 border border-white/10 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-brand-gold" />
              <span>{lesson.title}</span>
            </h4>
            <button
              type="button"
              disabled={!hasLoadedTrack}
              onClick={() => onDemoTechnique(activeDeck, lesson.technique)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-purple/35 hover:bg-brand-purple/55 border border-brand-neon/50 text-white text-xs font-extrabold transition-all disabled:opacity-35 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5 text-brand-gold" />
              <span>Watch &amp; Hear Demo on Deck {activeDeck}</span>
            </button>
          </div>

          <p className="text-xs text-neutral-300 leading-relaxed">{lesson.summary}</p>

          <ol className="space-y-1.5 text-xs text-neutral-300">
            {lesson.steps.map((step, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="w-5 h-5 rounded-full bg-brand-gold/15 border border-brand-gold/40 text-brand-gold font-mono text-[10px] font-black flex items-center justify-center shrink-0 mt-0.5">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>

          {/* Visual 4-Beat Guided Metronome Bar */}
          <div className="pt-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
              <span>Guided Tempo Pulse ({Math.round(bpm || 100)} BPM)</span>
              <span>{beatStep % 2 === 0 ? 'PUSH FWD ↻' : 'PULL BACK ↺'}</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {[0, 1, 2, 3].map((b) => (
                <div
                  key={b}
                  className={`h-2.5 rounded-full transition-all ${
                    beatStep === b
                      ? b % 2 === 0
                        ? 'bg-brand-gold shadow-[0_0_12px_#f5c344]'
                        : 'bg-cyan-400 shadow-[0_0_12px_#22d3ee]'
                      : 'bg-white/10'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Live Interactive Practice Scorecard */}
        <div className="lg:col-span-5 p-4 rounded-2xl bg-black/45 border border-white/10 flex flex-col justify-between gap-3">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" />
                <span>Live Practice Meter</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setHits(0);
                  setScore(0);
                  hitIntervalsRef.current = [];
                  setFeedback(`Reset! Practice ${lesson.title} on Deck ${activeDeck}.`);
                }}
                className="text-[10px] font-bold text-neutral-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 text-center">
                <p className="text-[10px] font-mono uppercase text-neutral-400">Clean Cuts</p>
                <p className="text-2xl font-black text-brand-gold font-mono mt-0.5">
                  {hits}
                  <span className="text-xs text-neutral-500">/{lesson.goalCount}</span>
                </p>
              </div>
              <div className="p-3 rounded-xl bg-white/[0.04] border border-white/10 text-center">
                <p className="text-[10px] font-mono uppercase text-neutral-400">Timing Score</p>
                <p className="text-2xl font-black text-emerald-300 font-mono mt-0.5">
                  {score > 0 ? `${score}%` : '--'}
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-brand-purple via-brand-gold to-emerald-400 transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          </div>

          <div
            className={`p-3 rounded-xl border text-xs font-bold flex items-center gap-2 ${
              completed
                ? 'bg-emerald-500/15 border-emerald-400/45 text-emerald-200'
                : 'bg-brand-gold/10 border-brand-gold/30 text-brand-gold'
            }`}
          >
            {completed ? (
              <>
                <Award className="w-4 h-4 text-emerald-300 shrink-0" />
                <span>Lesson Mastered! Try the next technique or freestyle live.</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{feedback}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

