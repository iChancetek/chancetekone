'use client';

import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import {
  Disc3,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Hand,
  Cpu,
} from 'lucide-react';
import { DeckId, DeckSnapshot } from '@/types/djchancemix';
import { computeAngularDelta } from '@/lib/djchancemix/scratch/vinylPhysics';
import {
  getSharedDJMixerEngine,
  LiveScratchTelemetry,
} from '@/lib/djchancemix/dualDeckEngine';

interface VinylTurntableProps {
  deckId: DeckId;
  deck: DeckSnapshot;
  isActive: boolean;
  sizeClass?: string;
  onTogglePlay: () => void;
  onTouchStart: () => void;
  onTouchMove: (deltaAngleRad: number, angularVelRadPerSec: number) => void;
  onTouchEnd: (releaseAngularVelRadPerSec: number) => void;
}

const VinylTurntableInner: React.FC<VinylTurntableProps> = ({
  deckId,
  deck,
  isActive,
  sizeClass = 'w-52 h-52 sm:w-60 sm:h-60 xl:w-64 xl:h-64',
  onTogglePlay,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
}) => {
  const isDeckA = deckId === 'A';
  const accentHex = isDeckA ? '#f5c344' : '#22d3ee';
  const accentGlow = isDeckA
    ? 'rgba(245, 195, 68, 0.35)'
    : 'rgba(34, 211, 238, 0.35)';

  const containerRef = useRef<HTMLDivElement | null>(null);
  const platterRef = useRef<HTMLDivElement | null>(null);
  const velocityBadgeRef = useRef<HTMLSpanElement | null>(null);

  // Per-deck independent pointer tracking (supports simultaneous Deck A + Deck B multi-touch!)
  const activePointerIdRef = useRef<number | null>(null);
  const prevAngleRef = useRef<number>(0);
  const prevMoveTimeRef = useRef<number>(0);
  const smoothedVelRef = useRef<number>(0);
  const isRotatingViewportRef = useRef<boolean>(false);

  const [fingerOverlay, setFingerOverlay] = useState<{ x: number; y: number } | null>(null);
  const [liveDirection, setLiveDirection] = useState<'forward' | 'backward' | 'stopped'>(
    deck.scratch.direction
  );

  // Keep latest onTouchEnd callback in a ref so the orientation listener NEVER tears down mid-timer!
  const onTouchEndRef = useRef(onTouchEnd);
  onTouchEndRef.current = onTouchEnd;

  // Rotation & Viewport Stability Guard:
  // Cancels any stuck pointer touch during portrait <-> landscape rotation without EVER leaving
  // the platter rotation flag stuck `true`!
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const handleOrientationShift = () => {
      isRotatingViewportRef.current = true;
      if (activePointerIdRef.current !== null) {
        activePointerIdRef.current = null;
        smoothedVelRef.current = 0;
        setFingerOverlay(null);
        try {
          onTouchEndRef.current(0);
        } catch { }
      }
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        isRotatingViewportRef.current = false;
        getSharedDJMixerEngine().ensurePlatterSpinning();
      }, 180);
    };
    window.addEventListener('orientationchange', handleOrientationShift);
    return () => {
      if (settleTimer) clearTimeout(settleTimer);
      isRotatingViewportRef.current = false;
      window.removeEventListener('orientationchange', handleOrientationShift);
    };
  }, []);

  // Ensure the engine's 60fps platter spin loop is active whenever this deck is playing
  const deckIsSpinning =
    deck.status === 'playing' || deck.status === 'transitioning' || deck.scratch.isScratchAudioActive;
  useEffect(() => {
    if (deckIsSpinning) {
      isRotatingViewportRef.current = false;
      getSharedDJMixerEngine().ensurePlatterSpinning();
    }
  }, [deckIsSpinning]);

  // Subscribe to 60fps zero-rerender DOM platter telemetry directly from DualDeckMixerEngine.
  // IMPORTANT: Only mutate CSS transform on platterRef and textContent on the childless
  // velocityBadgeRef — NEVER mutate textContent on a React-managed node with JSX children!
  useEffect(() => {
    const engine = getSharedDJMixerEngine();
    const applyTelemetry = (angleRad: number, velocity: number, dir: 'forward' | 'backward' | 'stopped') => {
      if (isRotatingViewportRef.current) return;
      const safeAngle = Number.isFinite(angleRad) ? angleRad : 0;
      const safeVel = Number.isFinite(velocity) ? velocity : 0;
      if (platterRef.current) {
        const deg = (safeAngle * 180) / Math.PI;
        platterRef.current.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (velocityBadgeRef.current) {
        const sign = safeVel > 0.02 ? '+' : '';
        velocityBadgeRef.current.textContent = `${sign}${safeVel.toFixed(2)}x`;
      }
      setLiveDirection((prev) => (prev === dir ? prev : dir));
    };

    // Initial position sync
    applyTelemetry(deck.scratch.angleRad, deck.scratch.velocity, deck.scratch.direction);
    engine.ensurePlatterSpinning();

    const unsub = engine.subscribeScratchTelemetry((t: LiveScratchTelemetry) => {
      if (t.deckId !== deckId) return;
      applyTelemetry(t.angleRad, t.velocity, t.direction);
    });

    return () => unsub();
  }, [deckId]);

  const computePointerPolar = (clientX: number, clientY: number) => {
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) return null;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    // Screen coordinates: Y points downward, so atan2(dy, dx) increases CLOCKWISE!
    const angle = Math.atan2(dy, dx);
    if (!Number.isFinite(angle)) return null;
    return {
      angle,
      localX: clientX - rect.left,
      localY: clientY - rect.top,
      radiusNorm: Math.hypot(dx, dy) / Math.max(1, rect.width / 2),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!deck.track) return;
    // Don't hijack clicks on the center play/pause button
    if ((e.target as HTMLElement).closest('button')) return;
    if (activePointerIdRef.current !== null) return;

    e.preventDefault();
    const polar = computePointerPolar(e.clientX, e.clientY);
    if (!polar) return;

    activePointerIdRef.current = e.pointerId;
    prevAngleRef.current = polar.angle;
    prevMoveTimeRef.current = performance.now();
    smoothedVelRef.current = 0;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch { }

    setFingerOverlay({ x: polar.localX, y: polar.localY });
    onTouchStart();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();

    const polar = computePointerPolar(e.clientX, e.clientY);
    if (!polar) return;

    const now = performance.now();
    const dtSec = Math.max(0.004, Math.min(0.08, (now - prevMoveTimeRef.current) / 1000));
    const deltaAngle = computeAngularDelta(prevAngleRef.current, polar.angle);

    prevAngleRef.current = polar.angle;
    prevMoveTimeRef.current = now;

    // Raw angular velocity (rad/s) with responsive 2-tap EMA smoothing
    const rawVel = deltaAngle / dtSec;
    smoothedVelRef.current = smoothedVelRef.current * 0.32 + rawVel * 0.68;

    setFingerOverlay({ x: polar.localX, y: polar.localY });
    onTouchMove(deltaAngle, smoothedVelRef.current);
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch { }

    const now = performance.now();
    // If finger paused >80ms before releasing, release cleanly with 0 flick velocity
    const releaseVel = now - prevMoveTimeRef.current > 80 ? 0 : smoothedVelRef.current;
    smoothedVelRef.current = 0;
    setFingerOverlay(null);
    onTouchEnd(releaseVel);
  };

  const isPlayingDeck =
    deck.status === 'playing' || deck.status === 'transitioning' || deck.scratch.isScratchAudioActive;
  const progressRatio =
    deck.duration > 0 ? Math.max(0, Math.min(1, deck.currentTime / deck.duration)) : 0;
  // Tonearm sweeps authentically from outer edge (14deg) to inner run-out groove (35deg)
  const tonearmDeg = deck.track ? 14 + progressRatio * 21 : 4;

  const isTouching = deck.scratch.isTouching || fingerOverlay !== null;

  return (
    <div className="flex flex-col items-center gap-2.5 select-none">
      {/* Live Scratch Status Telemetry Ribbon */}
      <div className="w-full flex items-center justify-between gap-2 text-[10px] font-mono">
        <div className="flex items-center gap-1.5">
          <span
            className={`px-2 py-0.5 rounded-md border font-black uppercase tracking-wider transition-colors ${liveDirection === 'backward'
              ? 'bg-fuchsia-500/20 border-fuchsia-400/60 text-fuchsia-300'
              : liveDirection === 'forward'
                ? isDeckA
                  ? 'bg-brand-gold/15 border-brand-gold/45 text-brand-gold'
                  : 'bg-cyan-500/15 border-cyan-400/45 text-cyan-300'
                : 'bg-white/5 border-white/15 text-neutral-400'
              }`}
          >
            {liveDirection === 'forward' ? 'FWD ↻' : liveDirection === 'backward' ? 'REV ↺' : 'HOLD ■'}
          </span>

          {/* Childless span updated imperatively at 60fps so React never conflicts with DOM text nodes */}
          <span
            ref={velocityBadgeRef}
            className="px-2 py-0.5 rounded-md bg-black/60 border border-white/10 text-white font-bold min-w-[46px] text-center"
            suppressHydrationWarning
          />

          {deck.scratch.activeTechnique && (
            <span className="px-2 py-0.5 rounded-md bg-brand-purple/35 border border-brand-neon/50 text-brand-gold font-black uppercase animate-pulse">
              {deck.scratch.activeTechnique.replace(/-/g, ' ')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[9px] font-bold ${deck.scratch.bufferReady
              ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300'
              : 'bg-white/5 border-white/10 text-neutral-400'
              }`}
            title={
              deck.scratch.bufferReady
                ? `Real-time bidirectional ${deck.scratch.engineKind} scratch buffer loaded`
                : 'Decoding stereo PCM buffer for AudioWorklet scratching'
            }
          >
            <Cpu className="w-2.5 h-2.5" />
            <span>
              {deck.scratch.bufferReady
                ? deck.scratch.engineKind === 'audioworklet'
                  ? 'Worklet 32-Bit'
                  : 'PCM Scratch'
                : deck.track
                  ? 'Buffering PCM'
                  : 'Standby'}
            </span>
          </span>
        </div>
      </div>

      {/* Turntable Chassis + Interactive Vinyl Platter */}
      <div className="relative flex items-center justify-center p-2.5 sm:p-3 rounded-[28px] bg-gradient-to-b from-[#171625] via-[#0d0c16] to-[#08070e] border border-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_16px_40px_rgba(0,0,0,0.75)]">
        {/* Decorative Corner Pitch Strobe Light */}
        <div
          className="absolute bottom-3 left-3 w-3 h-3 rounded-full transition-opacity"
          style={{
            background: isPlayingDeck ? accentHex : '#333',
            boxShadow: isPlayingDeck ? `0 0 12px ${accentHex}` : 'none',
          }}
        />

        {/* Animated S-Shaped DJ Tonearm (upper right) */}
        <div
          className="pointer-events-none absolute top-2 right-2 z-20 w-10 h-28 origin-[75%_14%] transition-transform duration-300"
          style={{ transform: `rotate(${tonearmDeg}deg)` }}
          aria-hidden="true"
        >
          {/* Pivot Base */}
          <div className="absolute top-0 right-0 w-7 h-7 rounded-full bg-gradient-to-br from-neutral-500 via-neutral-700 to-neutral-900 border border-white/25 shadow-lg flex items-center justify-center">
            <div className="w-2.5 h-2.5 rounded-full bg-neutral-300" />
          </div>
          {/* Tonearm Rod + Headshell Cartridge */}
          <svg viewBox="0 0 40 112" className="w-full h-full drop-shadow-[0_4px_6px_rgba(0,0,0,0.85)]">
            <path
              d="M 28 16 C 30 48, 22 68, 12 96"
              fill="none"
              stroke="url(#armGrad)"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <defs>
              <linearGradient id="armGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#d4d4d8" />
                <stop offset="50%" stopColor="#71717a" />
                <stop offset="100%" stopColor="#e4e4e7" />
              </linearGradient>
            </defs>
            <rect
              x="6"
              y="92"
              width="9"
              height="15"
              rx="2"
              transform="rotate(22 10 99)"
              fill="#18181b"
              stroke={accentHex}
              strokeWidth="1.2"
            />
          </svg>
        </div>

        {/* Interactive Touch Surface — touch-action: none prevents ALL unwanted mobile scrolling! */}
        <div
          ref={containerRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          style={{
            touchAction: 'none',
            boxShadow: isTouching
              ? `0 0 0 3px ${accentHex}, 0 0 34px ${accentGlow}`
              : isActive
                ? `0 0 0 2px ${accentGlow}, 0 12px 32px rgba(0,0,0,0.8)`
                : '0 0 0 1px rgba(255,255,255,0.12), 0 12px 28px rgba(0,0,0,0.75)',
          }}
          className={`relative ${sizeClass} rounded-full flex items-center justify-center transition-shadow cursor-grab active:cursor-grabbing select-none touch-none`}
          role="slider"
          aria-label={`Deck ${deckId} Virtual Vinyl Turntable — touch and drag clockwise or counterclockwise to scratch`}
          aria-valuemin={0}
          aria-valuemax={Math.round(deck.duration || 0)}
          aria-valuenow={Math.round(deck.currentTime || 0)}
        >
          {/* Outer Aluminum Strobe Bezel */}
          <div className="absolute inset-0 rounded-full bg-gradient-to-br from-neutral-700 via-neutral-900 to-black p-[7px] border border-white/15">
            {/* Rotating 12-Inch Vinyl Platter (mutated directly at 60fps via platterRef!) */}
            <div
              ref={platterRef}
              className="relative w-full h-full rounded-full overflow-hidden bg-[#09090d]"
              style={{
                willChange: isPlayingDeck || isTouching ? 'transform' : 'auto',
                backgroundImage:
                  'repeating-radial-gradient(circle at center, rgba(255,255,255,0.045) 0px, rgba(255,255,255,0.045) 1px, transparent 1.5px, transparent 4px)',
              }}
            >
              {/* Dynamic Vinyl Specular Sheen */}
              <div
                className="pointer-events-none absolute inset-0 rounded-full"
                style={{
                  background:
                    'conic-gradient(from 35deg, transparent 0deg, rgba(255,255,255,0.11) 24deg, transparent 58deg, transparent 180deg, rgba(255,255,255,0.09) 210deg, transparent 245deg)',
                }}
              />

              {/* Concentric Studio Groove Track Rings */}
              <div className="pointer-events-none absolute inset-[10%] rounded-full border border-white/[0.06]" />
              <div className="pointer-events-none absolute inset-[21%] rounded-full border border-white/[0.05]" />
              <div className="pointer-events-none absolute inset-[30%] rounded-full border border-white/[0.07]" />

              {/* High-Contrast White DJ Cue Marker Sticker (12 o'clock rotational tracker) */}
              <div
                className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 w-2.5 h-[26%] rounded-full shadow-[0_0_10px_rgba(255,255,255,0.75)]"
                style={{
                  background: `linear-gradient(to bottom, #ffffff, ${accentHex})`,
                }}
              />

              {/* Secondary 6 o'clock beat phase dot */}
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-white/45" />

              {/* Center Album Artwork Record Label */}
              <div
                className="absolute inset-[31%] rounded-full overflow-hidden border-2 shadow-[0_0_20px_rgba(0,0,0,0.9)] bg-neutral-900"
                style={{ borderColor: accentHex }}
              >
                {deck.track ? (
                  <Image
                    src={deck.track.coverUrl || '/images/studio_cover.jpg'}
                    alt={deck.track.title}
                    fill
                    unoptimized
                    draggable={false}
                    className="object-cover pointer-events-none"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-neutral-600">
                    <Disc3 className="w-8 h-8" />
                  </div>
                )}

                {/* Record label subtle radial ring */}
                <div className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-black/50" />
              </div>

              {/* Metallic Center Spindle */}
              <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-gradient-to-br from-neutral-200 via-neutral-500 to-neutral-900 border border-black/70 shadow-md" />
            </div>
          </div>

          {/* Live Finger Contact Halo Ring (follows touch coordinates!) */}
          {fingerOverlay && (
            <div
              className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full flex items-center justify-center"
              style={{
                left: `${fingerOverlay.x}px`,
                top: `${fingerOverlay.y}px`,
                width: '44px',
                height: '44px',
                background: `radial-gradient(circle, ${accentGlow}, transparent 70%)`,
                border: `2px solid ${accentHex}`,
              }}
            >
              {liveDirection === 'backward' ? (
                <RotateCcw className="w-4 h-4 text-white drop-shadow" />
              ) : liveDirection === 'forward' ? (
                <RotateCw className="w-4 h-4 text-white drop-shadow" />
              ) : (
                <Hand className="w-3.5 h-3.5 text-white drop-shadow" />
              )}
            </div>
          )}

          {/* Center-Bottom Quick Play/Pause Platter Trigger (does not block scratching!) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePlay();
            }}
            disabled={!deck.track}
            className={`absolute -bottom-2.5 right-3 z-30 w-10 h-10 rounded-full flex items-center justify-center shadow-xl border-2 border-[#0b0a14] transition-transform hover:scale-110 active:scale-95 disabled:opacity-30 cursor-pointer ${isDeckA ? 'bg-brand-gold text-black' : 'bg-cyan-400 text-black'
              }`}
            title={isPlayingDeck ? `Pause Deck ${deckId}` : `Play Deck ${deckId}`}
            aria-label={isPlayingDeck ? `Pause Deck ${deckId}` : `Play Deck ${deckId}`}
          >
            {isPlayingDeck ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          {/* Touch Scratch Prompt Pill when loaded & idle */}
          {deck.track && !isTouching && (
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-black/80 border border-white/15 text-[9px] font-bold uppercase tracking-wider text-neutral-300">
              Touch Vinyl to Scratch
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const VinylTurntable = React.memo(VinylTurntableInner);
VinylTurntable.displayName = 'VinylTurntable';

