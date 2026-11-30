'use client';

import React, { useMemo, useState } from 'react';
import Image from 'next/image';
import {
  Activity,
  Music2,
  Sliders,
  Sparkles,
  Volume2,
  Zap,
  RotateCcw,
  AlertTriangle,
  ShieldCheck,
  FolderOpen,
  Search,
  X,
  RefreshCw,
  Waves,
  Scissors,
  GraduationCap,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Flag,
  Rewind,
  OctagonX,
  Disc3,
} from 'lucide-react';
import {
  DeckEchoState,
  DeckId,
  DeckSnapshot,
  DJTrackSource,
  ECHO_BEAT_DIVISIONS,
  MixConfiguration,
  MixerEngineSnapshot,
  SCRATCH_MODE_PRESETS,
  ScratchReleaseBehavior,
  ScratchSettings,
  ScratchSkillMode,
  ScratchTechniqueId,
} from '@/types/djchancemix';
import { SCRATCH_TECHNIQUES } from '@/lib/djchancemix/scratch/vinylPhysics';
import { WaveformCanvas } from './WaveformCanvas';
import { VinylTurntable } from './VinylTurntable';

interface DualDeckConsoleProps {
  snapshot: MixerEngineSnapshot;
  config: MixConfiguration;
  availableTracks: DJTrackSource[];
  onSeekDeck: (deckId: DeckId, seconds: number) => void;
  onTempoChange: (deckId: DeckId, rate: number) => void;
  onDeckVolumeChange: (deckId: DeckId, volume: number) => void;
  onToggleDeckPlay: (deckId: DeckId) => void;
  onSyncDeckBpm: (deckId: DeckId) => void;
  onManualLoadDeck: (deckId: DeckId, track: DJTrackSource) => void;
  onCrossfaderChange: (pos: number) => void;
  onDjFilterChange: (amount: number) => void;
  onTriggerMixNow: () => void;
  // Touchscreen DJ Scratching Callbacks
  onPlatterTouchStart: (deckId: DeckId) => void;
  onPlatterTouchMove: (deckId: DeckId, deltaAngleRad: number, angularVelRadPerSec: number) => void;
  onPlatterTouchEnd: (deckId: DeckId, releaseAngularVelRadPerSec: number) => void;
  onDeckFaderGate: (deckId: DeckId, open: boolean) => void;
  onSetDeckCue: (deckId: DeckId) => void;
  onNeedleDrop: (deckId: DeckId) => void;
  onTriggerTechnique: (deckId: DeckId, tech: ScratchTechniqueId) => void;
  onScratchSkillMode: (mode: ScratchSkillMode) => void;
  onUpdateScratchSettings: (partial: Partial<ScratchSettings>) => void;
  onResumeAutoMixFromScratch: () => void;
  onToggleScratchTrainer: () => void;
  showScratchTrainer: boolean;
  // Per-Deck Beat-Synced Echo FX Callbacks
  onToggleDeckEcho: (deckId: DeckId, enabled: boolean) => void;
  onUpdateDeckEcho: (
    deckId: DeckId,
    partial: Partial<Pick<DeckEchoState, 'beatDivision' | 'wet' | 'feedback'>>
  ) => void;
  onTriggerDeckEchoOut: (deckId: DeckId) => void;
  sharedPlaylistGuestMode?: boolean;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const SKILL_MODES: ScratchSkillMode[] = ['beginner', 'intermediate', 'professional'];
const RELEASE_OPTIONS: Array<{ id: ScratchReleaseBehavior; label: string }> = [
  { id: 'resume-playback', label: 'Instant Resume' },
  { id: 'coast-to-play', label: 'Vinyl Inertia Coast' },
  { id: 'vinyl-stop', label: 'Vinyl Stop' },
];

export const DualDeckConsole: React.FC<DualDeckConsoleProps> = ({
  snapshot,
  config,
  availableTracks,
  onSeekDeck,
  onTempoChange,
  onDeckVolumeChange,
  onToggleDeckPlay,
  onSyncDeckBpm,
  onManualLoadDeck,
  onCrossfaderChange,
  onDjFilterChange,
  onTriggerMixNow,
  onPlatterTouchStart,
  onPlatterTouchMove,
  onPlatterTouchEnd,
  onDeckFaderGate,
  onSetDeckCue,
  onNeedleDrop,
  onTriggerTechnique,
  onScratchSkillMode,
  onUpdateScratchSettings,
  onResumeAutoMixFromScratch,
  onToggleScratchTrainer,
  showScratchTrainer,
  onToggleDeckEcho,
  onUpdateDeckEcho,
  onTriggerDeckEchoOut,
  sharedPlaylistGuestMode = false,
}) => {
  const [pickerDeck, setPickerDeck] = useState<DeckId | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [mobileDeckView, setMobileDeckView] = useState<'A' | 'B' | 'both'>('A');
  const [showScratchTuning, setShowScratchTuning] = useState(false);

  const plan = snapshot.activeTransitionPlan;
  const scratchSettings = snapshot.scratchSettings;
  const maxPct = config.maxTempoAdjustmentPercent;
  const minRate = 1 - maxPct / 100;
  const maxRate = 1 + maxPct / 100;

  const visibleTechniques = useMemo(() => {
    const mode = scratchSettings.skillMode;
    return SCRATCH_TECHNIQUES.filter((t) => {
      if (mode === 'professional') return true;
      if (mode === 'intermediate') return t.skillLevel !== 'professional' || t.id === 'transform';
      // Beginner: clean, forgiving essentials
      return t.skillLevel === 'beginner';
    });
  }, [scratchSettings.skillMode]);

  const filteredPickerTracks = useMemo(() => {
    if (!pickerDeck) return [];
    const q = pickerQuery.trim().toLowerCase();
    return availableTracks
      .filter((t) => {
        if (!q) return true;
        return (
          t.title.toLowerCase().includes(q) ||
          t.artistName.toLowerCase().includes(q) ||
          (t.genre || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [pickerDeck, pickerQuery, availableTracks]);

  const filterLabel =
    Math.abs(snapshot.djFilterAmount) < 0.04
      ? 'Clean Flat'
      : snapshot.djFilterAmount < 0
        ? `LPF ${Math.round(Math.abs(snapshot.djFilterAmount) * 100)}%`
        : `HPF ${Math.round(snapshot.djFilterAmount * 100)}%`;

  const renderDeck = (deckId: DeckId) => {
    const deck: DeckSnapshot = snapshot.decks[deckId];
    const isActive = snapshot.activeDeck === deckId;
    const isPlayingDeck =
      deck.status === 'playing' || deck.status === 'transitioning' || deck.scratch.isScratchAudioActive;
    const isDeckA = deckId === 'A';
    const accentText = isDeckA ? 'text-brand-gold' : 'text-cyan-300';
    const borderGlow = deck.scratch.isTouching
      ? isDeckA
        ? 'border-brand-gold shadow-[0_0_40px_rgba(245,195,68,0.28)]'
        : 'border-cyan-400 shadow-[0_0_40px_rgba(34,211,238,0.28)]'
      : isActive
        ? isDeckA
          ? 'border-brand-gold/55 shadow-[0_0_32px_rgba(245,195,68,0.16)]'
          : 'border-cyan-400/55 shadow-[0_0_32px_rgba(34,211,238,0.16)]'
        : deck.status === 'transitioning'
          ? 'border-fuchsia-400/55 shadow-[0_0_32px_rgba(232,121,249,0.2)]'
          : 'border-white/10';

    const tempoDeltaPct = Math.round((deck.playbackRate - 1) * 1000) / 10;
    const hotCues = (deck.analysis?.sections || []).slice(0, 5);

    // Responsive smartphone visibility: portrait single-deck switcher vs md+ side-by-side dual turntables!
    const mobileHideClass =
      mobileDeckView === 'both'
        ? ''
        : mobileDeckView === deckId
          ? ''
          : 'hidden md:block';

    return (
      <div
        key={deckId}
        className={`${mobileHideClass} rounded-3xl p-4 sm:p-5 bg-[#0a0a14]/95 border transition-all space-y-3.5 ${borderGlow}`}
      >
        {/* Deck Header + SYNC + Manual Load */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-widest border ${
                isDeckA
                  ? 'bg-brand-gold/15 text-brand-gold border-brand-gold/40'
                  : 'bg-cyan-500/15 text-cyan-300 border-cyan-400/40'
              }`}
            >
              Deck {deckId}
            </span>
            <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
              {deck.scratch.isTouching
                ? 'Scratching Live'
                : deck.scratch.reversePlayback
                  ? 'Reverse Play'
                  : isActive
                    ? deck.status === 'transitioning'
                      ? 'Mixing Out'
                      : isPlayingDeck
                        ? 'On Air'
                        : 'Loaded'
                    : deck.status === 'transitioning'
                      ? 'Mixing In'
                      : deck.track
                        ? 'Cued Next'
                        : 'Empty'}
            </span>
            {Math.abs(deck.bassEqDb) > 0.5 && (
              <span className="px-2 py-0.5 rounded-full bg-brand-purple/25 border border-brand-purple/50 text-brand-neon font-mono text-[9px] font-bold">
                EQ {deck.bassEqDb.toFixed(0)}dB
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSyncDeckBpm(deckId)}
              disabled={!deck.track}
              className="px-2.5 py-1 rounded-xl bg-brand-purple/25 hover:bg-brand-purple/45 border border-brand-purple/50 text-[10px] font-extrabold text-white flex items-center gap-1 transition-all disabled:opacity-35 cursor-pointer"
              title={`Beat-sync Deck ${deckId} BPM to the opposite deck`}
            >
              <RefreshCw className="w-3 h-3 text-brand-gold" />
              <span>SYNC</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPickerQuery('');
                setPickerDeck(deckId);
              }}
              className={`px-2.5 py-1 rounded-xl border text-[10px] font-extrabold flex items-center gap-1 transition-all cursor-pointer ${
                isDeckA
                  ? 'bg-brand-gold/15 hover:bg-brand-gold/30 border-brand-gold/40 text-brand-gold'
                  : 'bg-cyan-500/15 hover:bg-cyan-500/30 border-cyan-400/40 text-cyan-200'
              }`}
              title={`Manually choose any song to load onto Deck ${deckId}`}
            >
              <FolderOpen className="w-3 h-3" />
              <span>Load {deckId}</span>
            </button>
          </div>
        </div>

        {/* Track Identity & Live BPM / Key Chips */}
        <div className="space-y-1">
          <h4 className="text-sm sm:text-base font-extrabold text-white truncate">
            {deck.track?.title || `Tap "Load ${deckId}" to drop vinyl`}
          </h4>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-neutral-400 truncate max-w-[60%]">
              {deck.track?.artistName || 'Ready for live touchscreen scratching'}
            </p>
            <div className="flex items-center gap-1.5 text-[10px] font-mono">
              <span
                className={`px-2 py-0.5 rounded-md bg-white/5 border border-white/10 font-bold ${accentText}`}
              >
                {deck.effectiveBpm
                  ? `${deck.effectiveBpm} BPM`
                  : deck.analysis?.bpm
                    ? `${deck.analysis.bpm} BPM`
                    : '-- BPM'}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-brand-purple/20 border border-brand-purple/40 font-bold text-white">
                {deck.analysis?.camelotCode || '--'}
              </span>
            </div>
          </div>
        </div>

        {/* REALISTIC INTERACTIVE VIRTUAL VINYL TURNTABLE */}
        <VinylTurntable
          deckId={deckId}
          deck={deck}
          isActive={isActive}
          sizeClass={
            mobileDeckView !== 'both'
              ? 'w-60 h-60 sm:w-64 sm:h-64 md:w-56 md:h-56 xl:w-64 xl:h-64'
              : 'w-44 h-44 sm:w-52 sm:h-52 xl:w-60 xl:h-60'
          }
          onTogglePlay={() => onToggleDeckPlay(deckId)}
          onTouchStart={() => onPlatterTouchStart(deckId)}
          onTouchMove={(dAngle, vel) => onPlatterTouchMove(deckId, dAngle, vel)}
          onTouchEnd={(relVel) => onPlatterTouchEnd(deckId, relVel)}
        />

        {/* Core DJ Performance Action Row: CUE, SET CUE, FADER CUT PAD, REVERSE, BRAKE */}
        <div className="grid grid-cols-5 gap-1.5">
          <button
            type="button"
            disabled={!deck.track}
            onClick={() => onNeedleDrop(deckId)}
            className="py-2 px-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-[10px] font-black uppercase tracking-wider flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 disabled:opacity-35 cursor-pointer"
            title={`Needle Drop to Cue (${formatTime(deck.scratch.cuePointSec)})`}
          >
            <Flag className="w-3.5 h-3.5" />
            <span>CUE {formatTime(deck.scratch.cuePointSec)}</span>
          </button>

          <button
            type="button"
            disabled={!deck.track}
            onClick={() => onSetDeckCue(deckId)}
            className="py-2 px-1.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/15 text-neutral-200 text-[10px] font-extrabold uppercase flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 disabled:opacity-35 cursor-pointer"
            title="Store current playhead as Cue Point"
          >
            <Disc3 className="w-3.5 h-3.5 text-brand-gold" />
            <span>SET CUE</span>
          </button>

          {/* Touch-Responsive Momentary Fader Cut Pad (for live Chirp, Transform & Flare!) */}
          <button
            type="button"
            disabled={!deck.track}
            style={{ touchAction: 'none' }}
            onPointerDown={(e) => {
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {}
              onDeckFaderGate(deckId, false);
            }}
            onPointerUp={(e) => {
              e.preventDefault();
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {}
              onDeckFaderGate(deckId, true);
            }}
            onPointerCancel={() => onDeckFaderGate(deckId, true)}
            className={`py-2 px-1.5 rounded-xl border text-[10px] font-black uppercase flex flex-col items-center justify-center gap-0.5 transition-all select-none touch-none disabled:opacity-35 cursor-pointer ${
              !deck.scratch.faderGateOpen
                ? 'bg-rose-500 border-rose-300 text-white scale-95 shadow-[0_0_16px_rgba(244,63,94,0.65)]'
                : 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-400/40 text-rose-200'
            }`}
            title="Hold to mute/cut audio cleanly while scratching (Chirp, Transform, Flare)"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>{!deck.scratch.faderGateOpen ? 'CUT!' : 'FADER CUT'}</span>
          </button>

          <button
            type="button"
            disabled={!deck.track}
            onClick={() => onTriggerTechnique(deckId, 'reverse')}
            className={`py-2 px-1.5 rounded-xl border text-[10px] font-black uppercase flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 disabled:opacity-35 cursor-pointer ${
              deck.scratch.reversePlayback
                ? 'bg-fuchsia-500 text-white border-fuchsia-300 shadow-[0_0_16px_rgba(217,70,239,0.5)]'
                : 'bg-fuchsia-500/10 hover:bg-fuchsia-500/25 border-fuchsia-400/35 text-fuchsia-200'
            }`}
            title="Toggle real-time Reverse Playback (-1.0x backward audio)"
          >
            <Rewind className="w-3.5 h-3.5" />
            <span>REV</span>
          </button>

          <button
            type="button"
            disabled={!deck.track}
            onClick={() => onTriggerTechnique(deckId, 'vinyl-brake')}
            className="py-2 px-1.5 rounded-xl bg-white/5 hover:bg-amber-500/20 border border-white/15 hover:border-amber-400/45 text-neutral-200 hover:text-amber-200 text-[10px] font-extrabold uppercase flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 disabled:opacity-35 cursor-pointer"
            title={`Vinyl Brake power-down (${scratchSettings.brakeTimeMs}ms)`}
          >
            <OctagonX className="w-3.5 h-3.5 text-amber-400" />
            <span>BRAKE</span>
          </button>
        </div>

        {/* Real-Audio DJ Scratch Technique Pads (Press to latch ON continuously · Press again to release) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[9px] font-mono uppercase tracking-wider text-neutral-500">
            <span>Scratch Techniques · {SCRATCH_MODE_PRESETS[scratchSettings.skillMode].label}</span>
            <span className={deck.scratch.activeTechnique ? accentText : 'text-neutral-400'}>
              {deck.scratch.activeTechnique ? 'ACTIVE · Tap again to release' : 'Tap to Latch · Tap Again to Release'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {visibleTechniques
              .filter((t) => t.id !== 'reverse' && t.id !== 'vinyl-brake' && t.id !== 'needle-drop')
              .map((tech) => {
                const isRunning = deck.scratch.activeTechnique === tech.id;
                return (
                  <button
                    key={tech.id}
                    type="button"
                    disabled={!deck.track}
                    onClick={() => onTriggerTechnique(deckId, tech.id)}
                    title={
                      isRunning
                        ? `${tech.label} is running — press again to release`
                        : `${tech.description} Press to start continuously; press again to release.`
                    }
                    className={`px-2.5 py-1.5 rounded-xl text-[10px] font-extrabold border transition-all active:scale-95 disabled:opacity-35 cursor-pointer flex items-center gap-1.5 ${
                      isRunning
                        ? 'bg-brand-gold text-black border-brand-gold shadow-[0_0_16px_rgba(245,195,68,0.65)] ring-1 ring-white/50'
                        : 'bg-white/[0.04] hover:bg-brand-purple/25 border-white/10 hover:border-brand-gold/45 text-neutral-200 hover:text-white'
                    }`}
                  >
                    {isRunning && (
                      <span className="w-1.5 h-1.5 rounded-full bg-black animate-ping shrink-0" />
                    )}
                    <span>{tech.shortLabel}</span>
                  </button>
                );
              })}
          </div>
        </div>

        {/* Per-Deck Post-Fader Beat-Synced Echo FX Strip (Independent on Deck A & Deck B) */}
        <div
          className={`p-3 rounded-2xl border transition-all space-y-2.5 ${
            deck.echo.echoOutActive
              ? 'bg-fuchsia-500/15 border-fuchsia-400/60 shadow-[0_0_20px_rgba(217,70,239,0.22)]'
              : deck.echo.enabled
                ? isDeckA
                  ? 'bg-brand-gold/10 border-brand-gold/45 shadow-[0_0_16px_rgba(245,195,68,0.14)]'
                  : 'bg-cyan-500/10 border-cyan-400/45 shadow-[0_0_16px_rgba(34,211,238,0.14)]'
                : 'bg-black/35 border-white/10'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!deck.track}
                onClick={() => onToggleDeckEcho(deckId, !deck.echo.enabled)}
                className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider border flex items-center gap-1.5 transition-all active:scale-95 disabled:opacity-35 cursor-pointer ${
                  deck.echo.enabled
                    ? isDeckA
                      ? 'bg-brand-gold text-black border-brand-gold shadow-md'
                      : 'bg-cyan-400 text-black border-cyan-300 shadow-md'
                    : 'bg-white/5 hover:bg-white/15 border-white/15 text-neutral-200'
                }`}
                title={`Toggle Beat-Synced Echo FX on Deck ${deckId}`}
              >
                <Waves className="w-3.5 h-3.5" />
                <span>Echo {deck.echo.enabled ? 'ON' : 'OFF'}</span>
              </button>

              <span className="text-[10px] font-mono text-neutral-300">
                {deck.echo.beatDivision} · <span className={deck.echo.enabled ? accentText : 'text-neutral-400'}>{deck.echo.delayMs}ms</span>
              </span>
            </div>

            <button
              type="button"
              disabled={!deck.track}
              onClick={() => onTriggerDeckEchoOut(deckId)}
              className={`px-2.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider border flex items-center gap-1 transition-all active:scale-95 disabled:opacity-35 cursor-pointer ${
                deck.echo.echoOutActive
                  ? 'bg-fuchsia-500 text-white border-fuchsia-300 animate-pulse shadow-[0_0_16px_rgba(217,70,239,0.55)]'
                  : 'bg-fuchsia-500/15 hover:bg-fuchsia-500/30 border-fuchsia-400/40 text-fuchsia-200'
              }`}
              title={`1-Tap Post-Fader Echo Out on Deck ${deckId}: freezes & echoes out smoothly over the other turntable`}
            >
              <Sparkles className="w-3 h-3" />
              <span>{deck.echo.echoOutActive ? 'Echoing Out...' : 'Echo Out'}</span>
            </button>
          </div>

          {/* Beat-Synced Echo Time Division Selector */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[9px] font-mono uppercase tracking-wider text-neutral-500 mr-0.5">
              Beat:
            </span>
            {ECHO_BEAT_DIVISIONS.map((div) => {
              const selected = deck.echo.beatDivision === div;
              return (
                <button
                  key={div}
                  type="button"
                  disabled={!deck.track}
                  onClick={() => {
                    onUpdateDeckEcho(deckId, { beatDivision: div });
                    if (!deck.echo.enabled) onToggleDeckEcho(deckId, true);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-extrabold border transition-all disabled:opacity-35 cursor-pointer ${
                    selected
                      ? isDeckA
                        ? 'bg-brand-gold/25 border-brand-gold text-brand-gold'
                        : 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
                      : 'bg-white/5 hover:bg-white/10 border-white/10 text-neutral-400 hover:text-white'
                  }`}
                  title={`Sync Deck ${deckId} Echo to ${div} beat`}
                >
                  {div}
                </button>
              );
            })}
          </div>

          {/* Echo Wet Level & Feedback Sliders */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono">
                <span className="text-neutral-400 uppercase">Echo Level</span>
                <span className={`font-bold ${deck.echo.enabled ? accentText : 'text-neutral-400'}`}>
                  {Math.round(deck.echo.wet * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={deck.echo.wet}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  onUpdateDeckEcho(deckId, { wet: val });
                  if (val > 0.02 && !deck.echo.enabled) onToggleDeckEcho(deckId, true);
                }}
                className={`w-full cursor-pointer h-1.5 ${isDeckA ? 'accent-brand-gold' : 'accent-cyan-400'}`}
                aria-label={`Deck ${deckId} echo level`}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono">
                <span className="text-neutral-400 uppercase">Feedback</span>
                <span className={`font-bold ${deck.echo.enabled ? accentText : 'text-neutral-400'}`}>
                  {Math.round(deck.echo.feedback * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.1}
                max={0.85}
                step={0.02}
                value={deck.echo.feedback}
                onChange={(e) => onUpdateDeckEcho(deckId, { feedback: parseFloat(e.target.value) })}
                className={`w-full cursor-pointer h-1.5 ${isDeckA ? 'accent-brand-gold' : 'accent-cyan-400'}`}
                aria-label={`Deck ${deckId} echo feedback repeats`}
              />
            </div>
          </div>
        </div>

        {/* Waveform + Beat Grid Canvas (Tap anywhere for instant Needle Drop!) */}
        <div className="space-y-1.5">
          <WaveformCanvas
            analysis={deck.analysis}
            currentTime={deck.currentTime}
            duration={deck.duration}
            accentColor={isDeckA ? '#f5c344' : '#22d3ee'}
            secondaryColor={isDeckA ? 'rgba(245, 195, 68, 0.34)' : 'rgba(34, 211, 238, 0.34)'}
            mixOutSec={isActive ? plan?.mixOutSec ?? deck.analysis?.suggestedMixOutSec : null}
            cueInSec={!isActive ? plan?.cueInSec ?? deck.analysis?.suggestedCueInSec : null}
            transitionDurationSec={plan?.transitionDurationSec || 0}
            isActiveDeck={isActive}
            onSeek={(sec) => onSeekDeck(deckId, sec)}
          />
          <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400">
            <span>{formatTime(deck.currentTime)}</span>
            <span className="text-neutral-500">
              {isActive && plan?.mixOutSec
                ? `Mix-Out ${formatTime(plan.mixOutSec)}`
                : !isActive && plan?.cueInSec !== undefined
                  ? `Cue-In ${formatTime(plan.cueInSec)}`
                  : deck.analysis?.timeSignature || '4/4'}
            </span>
            <span>-{formatTime(Math.max(0, deck.duration - deck.currentTime))}</span>
          </div>
        </div>

        {/* Hot Cue Section Pads */}
        {hotCues.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <span className="text-[9px] font-mono uppercase tracking-wider text-neutral-500 shrink-0">
              Cues:
            </span>
            {hotCues.map((sec, idx) => (
              <button
                key={`${sec.type}-${idx}`}
                type="button"
                onClick={() => onSeekDeck(deckId, sec.startSec)}
                className="px-2 py-1 rounded-lg bg-white/5 hover:bg-brand-gold/20 border border-white/10 hover:border-brand-gold/40 text-[10px] font-bold uppercase text-neutral-300 hover:text-brand-gold transition-all shrink-0 cursor-pointer"
                title={`Needle Drop to ${sec.type} at ${formatTime(sec.startSec)}`}
              >
                {sec.type} {formatTime(sec.startSec)}
              </button>
            ))}
          </div>
        )}

        {/* Per-Deck Pitch / Tempo & Channel Gain Faders */}
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/10">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-neutral-400 uppercase">Pitch / Tempo</span>
              <div className="flex items-center gap-1">
                <span className={`font-bold ${tempoDeltaPct !== 0 ? accentText : 'text-neutral-300'}`}>
                  {tempoDeltaPct > 0 ? '+' : ''}
                  {tempoDeltaPct.toFixed(1)}%
                </span>
                {tempoDeltaPct !== 0 && (
                  <button
                    type="button"
                    onClick={() => onTempoChange(deckId, 1.0)}
                    className="p-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
                    title="Reset tempo to natural 0%"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            </div>
            <input
              type="range"
              min={minRate}
              max={maxRate}
              step={0.005}
              value={deck.playbackRate}
              onChange={(e) => onTempoChange(deckId, parseFloat(e.target.value))}
              className="w-full accent-brand-gold cursor-pointer h-1.5"
              aria-label={`Deck ${deckId} pitch slider`}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono">
              <span className="text-neutral-400 uppercase flex items-center gap-1">
                <Volume2 className="w-3 h-3" />
                Gain
              </span>
              <span className="text-neutral-300 font-bold">{Math.round(deck.volume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={deck.volume}
              onChange={(e) => onDeckVolumeChange(deckId, parseFloat(e.target.value))}
              className="w-full accent-brand-purple cursor-pointer h-1.5"
              aria-label={`Deck ${deckId} volume`}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <section className="space-y-4">
      {/* Touchscreen Scratching Toolbar: Skill Modes + Mobile Deck Switcher + Physics Tuning + Scratch Trainer */}
      <div className="rounded-3xl p-4 bg-[#0b0a16]/95 border border-white/10 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* 3 Scratch Modes: Beginner | Intermediate | Professional */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-black uppercase tracking-widest text-brand-gold mr-1">
              Scratch Mode:
            </span>
            {SKILL_MODES.map((m) => {
              const meta = SCRATCH_MODE_PRESETS[m];
              const active = scratchSettings.skillMode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onScratchSkillMode(m)}
                  title={meta.description}
                  className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                    active
                      ? 'bg-brand-gold text-black border-brand-gold shadow-[0_0_16px_rgba(245,195,68,0.3)]'
                      : 'bg-white/5 hover:bg-white/10 border-white/10 text-neutral-300 hover:text-white'
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Smartphone Portrait Deck Switcher (hidden on md+ tablets/desktops where both decks appear side by side) */}
            <div className="flex md:hidden items-center p-0.5 rounded-xl bg-white/5 border border-white/10 text-[11px] font-bold">
              {(['A', 'B', 'both'] as const).map((view) => (
                <button
                  key={view}
                  type="button"
                  onClick={() => setMobileDeckView(view)}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    mobileDeckView === view
                      ? 'bg-brand-gold text-black font-black'
                      : 'text-neutral-300'
                  }`}
                >
                  {view === 'both' ? 'Split' : `Deck ${view}`}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowScratchTuning((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                showScratchTuning
                  ? 'bg-brand-purple/30 border-brand-neon text-white'
                  : 'bg-white/5 hover:bg-white/10 border-white/10 text-neutral-300 hover:text-white'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-brand-gold" />
              <span>Vinyl Physics</span>
              {showScratchTuning ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={onToggleScratchTrainer}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                showScratchTrainer
                  ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                  : 'bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
              }`}
            >
              <GraduationCap className="w-4 h-4" />
              <span>Scratch Trainer</span>
            </button>
          </div>
        </div>

        {/* Manual Scratch AutoMix Override Banner */}
        {snapshot.manualScratchOverride && (
          <div className="p-2.5 px-3.5 rounded-2xl bg-brand-gold/15 border border-brand-gold/45 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-brand-gold font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>
                Manual DJ Control Active — AutoMix &amp; AI Radio DJ paused while you scratch.
              </span>
            </span>
            <button
              type="button"
              onClick={onResumeAutoMixFromScratch}
              className="px-3 py-1 rounded-xl bg-brand-gold text-black font-black text-[11px] uppercase tracking-wider hover:scale-105 transition-transform cursor-pointer"
            >
              Resume AutoMix
            </button>
          </div>
        )}

        {/* Collapsible Vinyl Physics & Scratch Sensitivity Rack */}
        {showScratchTuning && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-3 border-t border-white/10">
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-neutral-400">Sensitivity</span>
                <span className="text-brand-gold font-bold">{scratchSettings.sensitivity.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.4}
                max={2.5}
                step={0.05}
                value={scratchSettings.sensitivity}
                onChange={(e) => onUpdateScratchSettings({ sensitivity: parseFloat(e.target.value) })}
                className="w-full accent-brand-gold cursor-pointer h-1.5"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-neutral-400">Scratch Speed</span>
                <span className="text-cyan-300 font-bold">{scratchSettings.scratchSpeed.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={scratchSettings.scratchSpeed}
                onChange={(e) => onUpdateScratchSettings({ scratchSpeed: parseFloat(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer h-1.5"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-neutral-400">Platter Inertia</span>
                <span className="text-white font-bold">{Math.round(scratchSettings.inertia * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.1}
                max={0.95}
                step={0.05}
                value={scratchSettings.inertia}
                onChange={(e) => onUpdateScratchSettings({ inertia: parseFloat(e.target.value) })}
                className="w-full accent-brand-purple cursor-pointer h-1.5"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-neutral-400">Brake Time</span>
                <span className="text-amber-300 font-bold">{scratchSettings.brakeTimeMs}ms</span>
              </div>
              <input
                type="range"
                min={120}
                max={2000}
                step={40}
                value={scratchSettings.brakeTimeMs}
                onChange={(e) => onUpdateScratchSettings({ brakeTimeMs: parseInt(e.target.value, 10) })}
                className="w-full accent-amber-400 cursor-pointer h-1.5"
              />
            </div>

            <div className="space-y-1">
              <span className="text-[10px] font-mono text-neutral-400 block">Release Behavior</span>
              <div className="flex gap-1">
                {RELEASE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateScratchSettings({ releaseBehavior: opt.id })}
                    className={`flex-1 py-1 px-1 rounded-lg text-[9px] font-bold border transition-all cursor-pointer ${
                      scratchSettings.releaseBehavior === opt.id
                        ? 'bg-brand-gold text-black border-brand-gold'
                        : 'bg-white/5 border-white/10 text-neutral-300'
                    }`}
                  >
                    {opt.id === 'resume-playback' ? 'Resume' : opt.id === 'coast-to-play' ? 'Coast' : 'Stop'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dual Vinyl Turntable Decks Grid (Side-by-Side on Tablets, Landscape & Desktop; Full-Width Switchable on Portrait Phones) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {renderDeck('A')}
        {renderDeck('B')}
      </div>

      {/* Central Pro DJ Mixer Bridge: Live 16-Band Spectrum + DJ Filter Sweep + Crossfader + Telemetry */}
      <div
        className={`rounded-3xl p-4 sm:p-5 bg-gradient-to-r from-[#120d22]/95 via-[#0b0a15]/95 to-[#0a1420]/95 border transition-all space-y-4 ${
          snapshot.transitionPhase === 'mixing'
            ? 'border-brand-gold/60 shadow-[0_0_40px_rgba(245,195,68,0.18)]'
            : 'border-white/10'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-white/10">
          <div className="flex items-end gap-1 h-9 flex-1 max-w-md px-2 py-1 rounded-xl bg-black/50 border border-white/5">
            {snapshot.spectrumBands.map((val, idx) => (
              <div
                key={idx}
                className="flex-1 rounded-t-sm transition-all duration-75"
                style={{
                  height: `${Math.max(10, Math.round(val * 100))}%`,
                  background:
                    idx < 5
                      ? 'linear-gradient(to top, #7c3aed, #f5c344)'
                      : idx < 11
                        ? 'linear-gradient(to top, #f59e0b, #fde047)'
                        : 'linear-gradient(to top, #06b6d4, #67e8f9)',
                  opacity: snapshot.isPlaying ? 0.92 : 0.22,
                }}
              />
            ))}
          </div>

          <div className="flex items-center gap-3 min-w-[220px] sm:w-64">
            <div className="flex-1 space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono">
                <span className="text-neutral-400 uppercase flex items-center gap-1">
                  <Waves className="w-3 h-3 text-cyan-300" />
                  DJ Filter
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-cyan-300 font-bold">{filterLabel}</span>
                  {Math.abs(snapshot.djFilterAmount) >= 0.04 && (
                    <button
                      type="button"
                      onClick={() => onDjFilterChange(0)}
                      className="p-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
                      title="Reset DJ Filter to flat"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
              </div>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={snapshot.djFilterAmount}
                onChange={(e) => onDjFilterChange(parseFloat(e.target.value))}
                className="w-full h-1.5 accent-cyan-400 cursor-pointer"
                aria-label="Master DJ Color Filter Sweep"
              />
            </div>
          </div>
        </div>

        {/* Interactive Crossfader + VU Meter + Mix Now CTA */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex-1 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider">
              <span className="text-brand-gold">
                Deck A ({Math.round((1 - snapshot.crossfaderPosition) * 100)}%)
              </span>
              <span className="text-neutral-300 flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-brand-neon" />
                <span>
                  {snapshot.transitionPhase === 'mixing'
                    ? `Blending Live · ${Math.round(snapshot.transitionProgress * 100)}%`
                    : `Crossfader · ${config.crossfadeCurve}`}
                </span>
              </span>
              <span className="text-cyan-300">
                Deck B ({Math.round(snapshot.crossfaderPosition * 100)}%)
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={snapshot.crossfaderPosition}
              onChange={(e) => onCrossfaderChange(parseFloat(e.target.value))}
              className="w-full h-3 accent-brand-gold cursor-pointer"
              aria-label="DJ Crossfader Deck A to Deck B"
            />
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="w-28 space-y-1">
              <div className="flex items-center justify-between text-[9px] font-mono text-neutral-400">
                <span className="flex items-center gap-1">
                  <Activity className="w-3 h-3 text-emerald-400" />
                  OUTPUT
                </span>
                <span className={snapshot.limitingActive ? 'text-amber-400 font-bold' : 'text-emerald-400'}>
                  {snapshot.limitingActive ? 'LIMIT' : '-1 dBTP'}
                </span>
              </div>
              <div className="h-2 rounded-full bg-black/70 border border-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-brand-gold to-rose-500 transition-all duration-75"
                  style={{ width: `${Math.round(snapshot.vuLevel * 100)}%` }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={onTriggerMixNow}
              disabled={
                !snapshot.decks[snapshot.nextDeck].track || snapshot.transitionPhase === 'mixing'
              }
              className="px-4 py-2.5 rounded-2xl bg-gradient-to-r from-brand-gold to-amber-500 text-black text-xs font-black uppercase tracking-wider shadow-[0_0_20px_rgba(245,195,68,0.35)] hover:scale-105 active:scale-95 transition-all disabled:opacity-40 disabled:hover:scale-100 flex items-center gap-1.5 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>{snapshot.transitionPhase === 'mixing' ? 'Mixing...' : 'Mix Now'}</span>
            </button>
          </div>
        </div>

        {/* AI Transition Intelligence Readout */}
        {plan && (
          <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Sparkles className="w-4 h-4 text-brand-gold" />
                <span className="capitalize">{plan.transitionType.replace(/-/g, ' ')}</span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 font-mono text-[10px]">
                  {plan.compatibilityScore}% Match
                </span>
                <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-neutral-300 font-mono text-[10px]">
                  {plan.transitionDurationSec}s Blend
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                <span className="px-2 py-0.5 rounded-md bg-white/5 text-neutral-300">
                  BPM {plan.bpmCompatibility}%
                </span>
                <span className="px-2 py-0.5 rounded-md bg-white/5 text-neutral-300">
                  Key {plan.keyCompatibility}%
                </span>
                <span className="px-2 py-0.5 rounded-md bg-white/5 text-neutral-300">
                  Energy {plan.energyCompatibility}%
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md ${
                    plan.vocalOverlapRisk >= 62
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  Vocal Risk {plan.vocalOverlapRisk}%
                </span>
                <span className="px-2 py-0.5 rounded-md bg-brand-purple/20 text-brand-neon">
                  Conf {Math.round(plan.confidence * 100)}%
                </span>
              </div>
            </div>

            <p className="text-xs text-neutral-300 leading-relaxed flex items-start gap-2">
              <Music2 className="w-3.5 h-3.5 text-brand-gold shrink-0 mt-0.5" />
              <span>{plan.rationale}</span>
            </p>

            {plan.warnings.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {plan.warnings.map((w, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-500/10 border border-amber-400/30 text-[11px] text-amber-200"
                  >
                    <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                    <span>{w}</span>
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-3 text-[10px] text-neutral-400 font-mono pt-1 border-t border-white/5">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3 h-3 text-emerald-400" />
                {plan.preservePitch ? 'Pitch-Preserving Time Stretch' : 'Turntable Pitch Shift Enabled'}
              </span>
              <span>·</span>
              <span>
                {snapshot.webAudioActive
                  ? 'Web Audio 32-bit DSP + AudioWorklet Scratch Ready'
                  : 'Dual-Deck Stream Mode'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Manual Deck Track Picker Modal */}
      {pickerDeck && (
        <div
          className="fixed inset-0 z-[9996] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150"
          onClick={() => setPickerDeck(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-3xl p-5 sm:p-6 bg-[#0d0a1a] border border-brand-gold/40 shadow-2xl space-y-4 max-h-[85vh] flex flex-col"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="text-base font-black text-white">
                    Manually Load Song to Deck {pickerDeck}
                  </h4>
                  {sharedPlaylistGuestMode && (
                    <span className="px-2.5 py-0.5 rounded-full bg-brand-gold/15 border border-brand-gold/40 text-brand-gold text-[10px] font-black uppercase tracking-wider">
                      Shared Playlist Tracks Only
                    </span>
                  )}
                </div>
                <p className="text-xs text-neutral-400">
                  {sharedPlaylistGuestMode
                    ? `Pick any song from this shared playlist to drop onto Deck ${pickerDeck}. Create a free account to unlock the full ChanceTEK One catalog.`
                    : `Pick any song from your playlist, catalog, or local files to drop onto Deck ${pickerDeck}.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerDeck(null)}
                className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-neutral-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="Search title, artist, or genre..."
                autoFocus
                className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-white/5 border border-white/10 text-xs sm:text-sm text-white placeholder-neutral-400 focus:outline-none focus:border-brand-gold"
              />
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {filteredPickerTracks.map((track) => (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => {
                    onManualLoadDeck(pickerDeck, track);
                    setPickerDeck(null);
                  }}
                  className="w-full p-2.5 rounded-2xl bg-white/[0.03] hover:bg-brand-gold/15 border border-white/5 hover:border-brand-gold/40 flex items-center justify-between gap-3 text-left transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative w-10 h-10 rounded-xl overflow-hidden border border-white/10 shrink-0 bg-neutral-900">
                      <Image src={track.coverUrl} alt={track.title} fill unoptimized className="object-cover" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-white truncate">{track.title}</p>
                      <p className="text-[11px] text-neutral-400 truncate">
                        {track.artistName} · {track.genre}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-xl text-[10px] font-black uppercase shrink-0 ${
                      pickerDeck === 'A'
                        ? 'bg-brand-gold text-black'
                        : 'bg-cyan-400 text-black'
                    }`}
                  >
                    Load {pickerDeck}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
